"""ElevenLabs transcription and MP3 streaming transport."""

from asyncio import timeout
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from urllib.parse import quote

import httpx
import structlog

from app.core.config import settings

logger = structlog.get_logger(__name__)
BASE_URL = "https://api.elevenlabs.io/v1"
MP3_FORMAT = "mp3_44100_64"


class VoiceError(Exception):
    """A public voice failure with a fixed message safe for logs and responses."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


class ElevenLabsClient:
    def __init__(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport

    @property
    def stt_model(self) -> str:
        return settings.elevenlabs_stt_model.strip() or "scribe_v2"

    @property
    def tts_model(self) -> str:
        return settings.elevenlabs_tts_model.strip() or "eleven_flash_v2_5"

    @property
    def voice_id(self) -> str:
        return settings.elevenlabs_voice_id.strip()

    def _http_client(self, *, tts: bool = False) -> httpx.AsyncClient:
        api_key = settings.elevenlabs_api_key.get_secret_value().strip()
        if not api_key or (tts and not self.voice_id):
            raise VoiceError(503, "VOICE_UNAVAILABLE", "Dịch vụ giọng nói chưa được cấu hình.")
        return httpx.AsyncClient(
            base_url=BASE_URL,
            headers={"xi-api-key": api_key},
            timeout=httpx.Timeout(settings.elevenlabs_timeout_seconds, connect=3.0),
            transport=self._transport,
        )

    @staticmethod
    def _check_status(response: httpx.Response) -> None:
        if response.is_success:
            return
        logger.warning("elevenlabs_request_failed", upstream_status=response.status_code)
        if response.status_code == 429:
            raise VoiceError(429, "VOICE_PROVIDER_RATE_LIMIT", "Dịch vụ giọng nói đang quá tải.")
        raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.")

    async def transcribe(self, audio: bytes, mime: str, keyterms: Sequence[str]) -> str:
        fields = {
            "model_id": self.stt_model,
            "language_code": "vie",
            "tag_audio_events": "false",
            "keyterms": list(keyterms),
        }
        try:
            async with self._http_client() as client, timeout(settings.elevenlabs_timeout_seconds):
                response = await client.post(
                    "speech-to-text",
                    data=fields,
                    files={"file": (f"prompt.{mime.split('/')[-1]}", audio, mime)},
                )
                self._check_status(response)
                payload = response.json()
        except (httpx.TimeoutException, TimeoutError):
            raise VoiceError(504, "VOICE_TIMEOUT", "Dịch vụ giọng nói phản hồi quá chậm.") from None
        except (httpx.HTTPError, ValueError):
            raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.") from None

        transcript = payload.get("text") if isinstance(payload, dict) else None
        if not isinstance(transcript, str):
            raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.")
        if not transcript.strip():
            raise VoiceError(422, "VOICE_NO_SPEECH", "Không nghe thấy giọng nói trong bản ghi.")
        return transcript.strip()

    @asynccontextmanager
    async def stream_tts(self, text: str) -> AsyncIterator[AsyncIterator[bytes]]:
        """Keep the upstream response open while the caller consumes its audio."""
        try:
            async with self._http_client(tts=True) as client, client.stream(
                "POST",
                f"text-to-speech/{quote(self.voice_id, safe='')}/stream",
                params={"output_format": MP3_FORMAT},
                headers={"Accept": "audio/mpeg"},
                json={"text": text, "model_id": self.tts_model, "language_code": "vi"},
            ) as response:
                self._check_status(response)
                if response.headers.get("content-type", "").split(";", 1)[0] != "audio/mpeg":
                    raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.")
                yield self._audio_chunks(response)
        except httpx.TimeoutException:
            raise VoiceError(504, "VOICE_TIMEOUT", "Dịch vụ giọng nói phản hồi quá chậm.") from None
        except (httpx.HTTPError, ValueError):
            raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.") from None

    @staticmethod
    async def _audio_chunks(response: httpx.Response) -> AsyncIterator[bytes]:
        try:
            async for chunk in response.aiter_bytes():
                if chunk:
                    yield chunk
        except httpx.TimeoutException:
            raise VoiceError(504, "VOICE_TIMEOUT", "Dịch vụ giọng nói phản hồi quá chậm.") from None
        except httpx.HTTPError:
            raise VoiceError(502, "VOICE_PROVIDER_ERROR", "Dịch vụ giọng nói gặp sự cố.") from None
