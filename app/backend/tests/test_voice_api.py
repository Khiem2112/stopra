"""Voice route tests with an in-process ElevenLabs transport and Redis substitute."""

import json
from asyncio import Event, create_task, wait_for
from collections.abc import AsyncIterator, Callable
from email import policy
from email.parser import BytesParser
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr
from structlog.testing import capture_logs

from app.api.v1.dependencies import get_redis_client
from app.api.v1.voice import get_elevenlabs_client
from app.clients.elevenlabs_client import ElevenLabsClient, VoiceError
from app.core.config import settings
from app.main import create_app

FAKE_KEY = "elevenlabs-test-key-that-must-not-leak"
TRANSCRIPT = "Đi từ Chợ Bến Thành đến Nhà thờ Đức Bà."
WEBM = b"\x1a\x45\xdf\xa3mock-recording"
STT = "/api/v1/voice/transcribe"
TTS = "/api/v1/voice/tts"


class FakeRedis:
    def __init__(self) -> None:
        self.counts: dict[str, int] = {}
        self.cache: dict[str, str] = {}
        self.available = True

    async def increment_with_expiry(self, key: str, window: int, *, request_id: str) -> int | None:
        if not self.available:
            return None
        self.counts[key] = self.counts.get(key, 0) + 1
        return self.counts[key]

    async def get_json(self, key: str, *, request_id: str) -> str | None:
        return self.cache.get(key)

    async def set_json(self, key: str, value: str, ttl: int, *, request_id: str) -> None:
        assert ttl == settings.voice_tts_cache_ttl_seconds
        self.cache[key] = value


@pytest.fixture
def voice_app(monkeypatch: pytest.MonkeyPatch) -> tuple[FastAPI, FakeRedis]:
    monkeypatch.setattr(settings, "elevenlabs_api_key", SecretStr(FAKE_KEY))
    monkeypatch.setattr(settings, "elevenlabs_voice_id", "mock-voice")
    monkeypatch.setattr(settings, "elevenlabs_stt_model", "scribe_v2")
    monkeypatch.setattr(settings, "elevenlabs_tts_model", "eleven_flash_v2_5")
    redis = FakeRedis()
    application = create_app()
    application.dependency_overrides[get_redis_client] = lambda: redis
    return application, redis


def use_transport(application: FastAPI, handler: Callable[[httpx.Request], httpx.Response]) -> None:
    service = ElevenLabsClient(httpx.MockTransport(handler))
    application.dependency_overrides[get_elevenlabs_client] = lambda: service


def api(application: FastAPI, ip: str = "198.51.100.1") -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application, client=(ip, 12345)),
        base_url="http://testserver",
    )


def unexpected_provider_call(request: httpx.Request) -> httpx.Response:
    pytest.fail(f"Unexpected provider request to {request.url.path}")


@pytest.mark.parametrize(("mime", "audio"), [
    ("audio/webm;codecs=opus", WEBM),
    ("audio/mp4", b"\x00\x00\x00\x18ftypmp42"),
    ("audio/ogg", b"OggSmock-recording"),
    ("audio/x-wav", b"RIFF\x00\x00\x00\x00WAVE"),
])
async def test_transcribe_vietnamese_with_keyterms(
    voice_app: tuple[FastAPI, FakeRedis], mime: str, audio: bytes,
) -> None:
    def provider(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/speech-to-text"
        assert request.headers["xi-api-key"] == FAKE_KEY
        content_type = request.headers["Content-Type"]
        message = BytesParser(policy=policy.default).parsebytes(
            f"Content-Type: {content_type}\r\n\r\n".encode() + request.content,
        )
        form: dict[str, list[bytes]] = {}
        for part in message.iter_parts():
            form.setdefault(part.get_param("name", header="content-disposition"), []).append(
                part.get_payload(decode=True),
            )
        assert form["model_id"] == [b"scribe_v2"]
        assert form["language_code"] == [b"vie"]
        assert "Nhà thờ Đức Bà".encode() in form["keyterms"]
        assert "Chợ Bến Thành".encode() in form["keyterms"]
        assert form["file"] == [audio]
        return httpx.Response(200, json={"text": f" {TRANSCRIPT} "})

    application, _ = voice_app
    use_transport(application, provider)
    async with api(application) as client:
        response = await client.post(STT, files={"file": ("prompt", audio, mime)})
    assert response.status_code == 200, response.text
    assert response.json() == {
        "transcript": TRANSCRIPT, "provider": "elevenlabs",
        "latency_ms": response.json()["latency_ms"],
    }
    assert response.json()["latency_ms"] >= 0
    assert response.headers["cache-control"] == "no-store"


class ControlledAudio(httpx.AsyncByteStream):
    def __init__(self, *, fail: bool = False) -> None:
        self.continue_stream = Event()
        self.closed = False
        self.fail = fail

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield b"first-mp3-frame"
        await self.continue_stream.wait()
        if self.fail:
            raise httpx.ReadTimeout(FAKE_KEY)
        yield b"last-mp3-frame"

    async def aclose(self) -> None:
        self.closed = True


@pytest.mark.parametrize("termination", ["success", "disconnect", "timeout"])
async def test_tts_streams_and_caches_only_completed_audio(
    voice_app: tuple[FastAPI, FakeRedis], termination: str,
) -> None:
    application, redis = voice_app
    upstream = ControlledAudio(fail=termination == "timeout")
    calls = []

    def provider(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/text-to-speech/mock-voice/stream"
        assert request.url.params["output_format"].startswith("mp3_")
        assert request.headers["xi-api-key"] == FAKE_KEY
        calls.append(json.loads(request.content))
        return httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, stream=upstream)

    use_transport(application, provider)
    text = f"Bạn vừa nói: {TRANSCRIPT} " * 12
    request_bytes = json.dumps({"text": text}).encode()
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1", "method": "POST", "scheme": "http", "path": TTS,
        "query_string": b"", "headers": [(b"content-type", b"application/json")],
        "client": ("198.51.100.1", 12345),
    }
    messages: list[dict[str, Any]] = []
    receiving = True
    first_chunk = Event()
    disconnected = Event()

    async def receive() -> dict[str, Any]:
        nonlocal receiving
        if receiving:
            receiving = False
            return {"type": "http.request", "body": request_bytes}
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        messages.append(message)
        if message.get("body") == b"first-mp3-frame":
            first_chunk.set()

    task = create_task(application(scope, receive, send))
    await wait_for(first_chunk.wait(), timeout=2)
    assert not redis.cache
    if termination == "disconnect":
        disconnected.set()
    else:
        upstream.continue_stream.set()

    if termination == "timeout":
        with pytest.raises(VoiceError, match="phản hồi quá chậm") as raised:
            await wait_for(task, timeout=2)
        assert raised.value.__suppress_context__
        assert FAKE_KEY not in str(raised.value)
    else:
        await wait_for(task, timeout=2)

    assert upstream.closed
    assert messages[0]["status"] == 200
    assert (b"x-accel-buffering", b"no") in messages[0]["headers"]
    assert (b"content-type", b"audio/mpeg") in messages[0]["headers"]
    assert calls[0]["model_id"] == "eleven_flash_v2_5"
    assert len(calls[0]["text"]) <= settings.voice_max_tts_chars
    assert calls[0]["text"].startswith("Bạn vừa nói: ")

    if termination == "success":
        assert redis.cache
        async with api(application) as client:
            cached = await client.post(TTS, json={"text": text})
        assert cached.content == b"first-mp3-framelast-mp3-frame"
        assert len(calls) == 1
    else:
        assert not redis.cache


@pytest.mark.parametrize(("path", "kwargs"), [
    (STT, {"files": {"file": ("voice.webm", WEBM, "audio/webm")}}),
    (TTS, {"json": {"text": TRANSCRIPT}}),
])
async def test_missing_key_and_redis_degradation(
    voice_app: tuple[FastAPI, FakeRedis], monkeypatch: pytest.MonkeyPatch,
    path: str, kwargs: dict[str, Any],
) -> None:
    application, redis = voice_app
    use_transport(application, unexpected_provider_call)
    monkeypatch.setattr(settings, "elevenlabs_api_key", SecretStr(""))
    async with api(application) as client:
        response = await client.post(path, **kwargs)
        assert response.status_code == 503
        assert response.json()["code"] == "VOICE_UNAVAILABLE"
        redis.available = False
        monkeypatch.setattr(settings, "elevenlabs_api_key", SecretStr(FAKE_KEY))
        response = await client.post(path, **kwargs)
        assert response.status_code == 503
        assert response.json()["code"] == "VOICE_UNAVAILABLE"


@pytest.mark.parametrize(("audio", "mime", "status"), [
    (WEBM + b"x" * 64, "audio/webm", 413),
    (WEBM + b"x" * 70_000, "audio/webm", 413),
    (WEBM, "text/plain", 415),
    (b"not-a-webm", "audio/webm", 415),
    (b"", "audio/webm", 422),
])
async def test_audio_limits_and_validation(
    voice_app: tuple[FastAPI, FakeRedis], monkeypatch: pytest.MonkeyPatch,
    audio: bytes, mime: str, status: int,
) -> None:
    application, _ = voice_app
    monkeypatch.setattr(settings, "voice_max_audio_bytes", 64)
    use_transport(application, unexpected_provider_call)
    async with api(application) as client:
        response = await client.post(STT, files={"file": ("clip", audio, mime)})
    assert response.status_code == status
    assert "request_id" in response.json()


async def test_per_operation_ip_limit_ignores_spoofed_forwarded_headers(
    voice_app: tuple[FastAPI, FakeRedis], monkeypatch: pytest.MonkeyPatch,
) -> None:
    application, _ = voice_app
    use_transport(application, unexpected_provider_call)
    monkeypatch.setattr(settings, "voice_rate_limit_requests", 1)
    async with api(application) as client, api(application, "198.51.100.2") as other_client:
        assert (await client.post(STT)).status_code == 415
        rejected = await client.post(STT, headers={"X-Forwarded-For": "198.51.100.2"})
        assert rejected.status_code == 429
        assert rejected.headers["Retry-After"] == str(settings.rate_limit_window_seconds)
        assert rejected.json()["code"] == "VOICE_RATE_LIMIT"
        assert (await other_client.post(STT)).status_code == 415
        assert (await client.post(TTS, json={"text": " "})).status_code == 422
        assert (await client.post(TTS, json={"text": " "})).status_code == 429


@pytest.mark.parametrize(("status", "public_status", "code"), [
    (429, 429, "VOICE_PROVIDER_RATE_LIMIT"),
    (401, 502, "VOICE_PROVIDER_ERROR"),
    (500, 502, "VOICE_PROVIDER_ERROR"),
    (None, 504, "VOICE_TIMEOUT"),
])
async def test_upstream_errors_are_redacted_before_headers(
    voice_app: tuple[FastAPI, FakeRedis], status: int | None, public_status: int, code: str,
) -> None:
    def provider(request: httpx.Request) -> httpx.Response:
        if status is None:
            raise httpx.ReadTimeout(FAKE_KEY, request=request)
        return httpx.Response(status, json={"detail": FAKE_KEY})

    application, _ = voice_app
    use_transport(application, provider)
    with capture_logs() as logs:
        async with api(application) as client:
            stt = await client.post(STT, files={"file": ("voice.webm", WEBM, "audio/webm")})
            tts = await client.post(TTS, json={"text": TRANSCRIPT})
    for response in (stt, tts):
        assert response.status_code == public_status
        assert response.json()["code"] == code
        assert FAKE_KEY not in response.text
    assert FAKE_KEY not in repr(logs)
