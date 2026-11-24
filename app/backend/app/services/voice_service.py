"""Voice quota, validation, transcription, and short-lived echo caching."""

import base64
import hashlib
import json
import time
import unicodedata
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from typing import Literal

import structlog

from app.clients.elevenlabs_client import MP3_FORMAT, ElevenLabsClient, VoiceError
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.schemas.voice import TranscriptionResponse

logger = structlog.get_logger(__name__)
_KEYTERMS = (
    "Chợ Bến Thành", "Nhà thờ Đức Bà", "Landmark 81", "Nguyễn Huệ", "Võ Văn Tần",
    "Hàng Xanh", "Cát Lái", "Thảo Điền", "Tân Sơn Nhất", "Bến Bạch Đằng",
)
_AUDIO_MIME_TYPES = {
    "audio/webm": "audio/webm",
    "audio/mp4": "audio/mp4",
    "audio/ogg": "audio/ogg",
    "audio/wav": "audio/wav",
    "audio/wave": "audio/wav",
    "audio/x-wav": "audio/wav",
    "video/webm": "audio/webm",
    "video/mp4": "audio/mp4",
    "application/ogg": "audio/ogg",
}
_CACHE_MAX_AUDIO_BYTES = 512 * 1024


def _match_container(audio: bytes, mime: str) -> bool:
    match mime:
        case "audio/webm":
            return audio.startswith(b"\x1a\x45\xdf\xa3")
        case "audio/mp4":
            return audio[4:8] == b"ftyp"
        case "audio/ogg":
            return audio.startswith(b"OggS")
        case "audio/wav":
            return audio.startswith(b"RIFF") and audio[8:12] == b"WAVE"
        case _:
            return False


def _shorten_echo(value: str) -> str:
    text = unicodedata.normalize("NFC", value.strip())
    limit = settings.voice_max_tts_chars
    if len(text) <= limit:
        return text
    clipped = text[:limit]
    if not text[limit].isspace() and not clipped[-1].isspace():
        whole_words, _, _ = clipped.rpartition(" ")
        clipped = whole_words or clipped
    return clipped.rstrip()


class VoiceService:
    def __init__(self, client: ElevenLabsClient, redis: RedisCacheClient, request_id: str) -> None:
        self._client = client
        self._redis = redis
        self._request_id = request_id

    async def check_quota(self, operation: Literal["transcribe", "tts"], ip: str) -> None:
        count = await self._redis.increment_with_expiry(
            f"ratelimit:v1:voice:{operation}:{ip}",
            settings.rate_limit_window_seconds,
            request_id=self._request_id,
        )
        if count is None:
            raise VoiceError(503, "VOICE_UNAVAILABLE", "Dịch vụ giọng nói tạm gián đoạn.")
        if count > settings.voice_rate_limit_requests:
            raise VoiceError(429, "VOICE_RATE_LIMIT", "Quá nhiều yêu cầu giọng nói. Vui lòng chờ.")

    async def transcribe(self, audio: bytes, content_type: str) -> TranscriptionResponse:
        if len(audio) > settings.voice_max_audio_bytes:
            raise VoiceError(413, "VOICE_AUDIO_TOO_LARGE", "Bản ghi vượt quá dung lượng cho phép.")
        if not audio:
            raise VoiceError(422, "VOICE_EMPTY_AUDIO", "Bản ghi trống. Hãy thử nói lại.")
        mime = _AUDIO_MIME_TYPES.get(content_type.split(";", 1)[0].strip().lower())
        if mime is None or not _match_container(audio, mime):
            raise VoiceError(415, "VOICE_UNSUPPORTED_AUDIO", "Định dạng bản ghi chưa được hỗ trợ.")

        started = time.perf_counter()
        transcript = await self._client.transcribe(audio, mime, _KEYTERMS)
        return TranscriptionResponse(
            transcript=transcript,
            latency_ms=round((time.perf_counter() - started) * 1000, 2),
        )

    async def tts(self, text: str, resources: AsyncExitStack) -> bytes | AsyncIterator[bytes]:
        text = _shorten_echo(text)
        if not text:
            raise VoiceError(422, "VOICE_EMPTY_TEXT", "Hãy nhập câu cần đọc lại.")

        cache_identity = json.dumps([self._client.voice_id, self._client.tts_model, MP3_FORMAT, text])
        digest = hashlib.sha256(cache_identity.encode()).hexdigest()
        key = f"voice:tts:v1:{digest}"
        cached = await self._redis.get_json(key, request_id=self._request_id)
        if isinstance(cached, str):
            try:
                audio = base64.b64decode(cached, validate=True)
            except ValueError:
                audio = b""
            if audio:
                return audio

        source = await resources.enter_async_context(self._client.stream_tts(text))
        first = await anext(source, None)
        if first is None:
            raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói không trả về audio.")
        return self._stream_and_cache(source, first, key)

    async def _stream_and_cache(
        self, source: AsyncIterator[bytes], first: bytes, key: str,
    ) -> AsyncIterator[bytes]:
        cache = bytearray(first) if len(first) <= _CACHE_MAX_AUDIO_BYTES else None
        yield first
        try:
            async for chunk in source:
                if cache is not None:
                    if len(cache) + len(chunk) <= _CACHE_MAX_AUDIO_BYTES:
                        cache.extend(chunk)
                    else:
                        cache = None
                yield chunk
        except VoiceError as exc:
            # Headers are committed. End the connection without caching a partial response.
            logger.warning("voice_stream_interrupted", code=exc.code, request_id=self._request_id)
            raise

        if cache is not None:
            await self._redis.set_json(
                key,
                base64.b64encode(cache).decode("ascii"),
                settings.voice_tts_cache_ttl_seconds,
                request_id=self._request_id,
            )
