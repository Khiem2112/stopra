"""HTTP transport for Vietnamese voice prompts and confirmation audio."""

from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from python_multipart.exceptions import MultipartParseError
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.api.v1.dependencies import get_metrics_registry, get_redis_client, get_request_id
from app.clients.elevenlabs_client import ElevenLabsClient, VoiceError
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.schemas.voice import TextToSpeechRequest, TranscriptionResponse
from app.services.voice_service import VoiceService

voice_router = APIRouter(prefix="/voice", tags=["voice"])
_MULTIPART_OVERHEAD = 64 * 1024
_AUDIO_HEADERS = {"X-Accel-Buffering": "no", "Cache-Control": "no-store"}


class _UploadTooLarge(MultiPartException):
    pass


def get_elevenlabs_client() -> ElevenLabsClient:
    return ElevenLabsClient()


def get_voice_service(
    request: Request,
    client: Annotated[ElevenLabsClient, Depends(get_elevenlabs_client)],
    redis: Annotated[RedisCacheClient, Depends(get_redis_client)],
) -> VoiceService:
    return VoiceService(client, redis, get_request_id(request))


async def _stream_resources() -> AsyncIterator[AsyncExitStack]:
    async with AsyncExitStack() as resources:
        yield resources


def _voice_error(request: Request, error: VoiceError) -> JSONResponse:
    headers = {}
    if error.code == "VOICE_RATE_LIMIT":
        get_metrics_registry(request).record_rate_limit_rejected()
        headers["Retry-After"] = str(settings.rate_limit_window_seconds)
    return JSONResponse(
        status_code=error.status_code,
        content={"code": error.code, "message": str(error), "request_id": get_request_id(request)},
        headers=headers,
    )


def _client_ip(request: Request) -> str:
    # The ASGI server resolves forwarded addresses only at the trusted proxy boundary.
    return request.client.host if request.client else "unknown"


async def _bounded_body(request: Request) -> AsyncIterator[bytes]:
    remaining = settings.voice_max_audio_bytes + _MULTIPART_OVERHEAD
    async for chunk in request.stream():
        remaining -= len(chunk)
        if remaining < 0:
            raise _UploadTooLarge("Audio upload exceeds the request limit.")
        yield chunk


async def _read_upload(request: Request) -> tuple[bytes, str]:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "multipart/form-data":
        raise VoiceError(415, "VOICE_INVALID_UPLOAD", "Hãy gửi một tệp audio trong biểu mẫu.")
    try:
        form = await MultiPartParser(
            request.headers, _bounded_body(request), max_files=1, max_fields=0,
        ).parse()
    except _UploadTooLarge:
        raise VoiceError(413, "VOICE_AUDIO_TOO_LARGE", "Bản ghi vượt quá dung lượng cho phép.") from None
    except (MultiPartException, MultipartParseError):
        raise VoiceError(400, "VOICE_INVALID_UPLOAD", "Biểu mẫu tải bản ghi không hợp lệ.") from None

    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise VoiceError(422, "VOICE_INVALID_UPLOAD", "Hãy chọn tệp audio cần chuyển thành chữ.")
        return await upload.read(settings.voice_max_audio_bytes + 1), upload.content_type or ""
    finally:
        await form.close()


@voice_router.post(
    "/transcribe",
    response_model=TranscriptionResponse,
    openapi_extra={"requestBody": {"required": True, "content": {
        "multipart/form-data": {"schema": {"type": "object", "required": ["file"], "properties": {
            "file": {"type": "string", "format": "binary"},
        }}},
    }}},
)
async def transcribe(
    request: Request,
    service: Annotated[VoiceService, Depends(get_voice_service)],
) -> TranscriptionResponse | JSONResponse:
    try:
        await service.check_quota("transcribe", _client_ip(request))
        audio, mime = await _read_upload(request)
        return await service.transcribe(audio, mime)
    except VoiceError as exc:
        return _voice_error(request, exc)


@voice_router.post(
    "/tts", response_class=StreamingResponse,
    responses={200: {"content": {"audio/mpeg": {"schema": {"type": "string", "format": "binary"}}}}},
)
async def tts(
    payload: TextToSpeechRequest,
    request: Request,
    service: Annotated[VoiceService, Depends(get_voice_service)],
    resources: Annotated[AsyncExitStack, Depends(_stream_resources)],
) -> Response:
    try:
        await service.check_quota("tts", _client_ip(request))
        audio = await service.tts(payload.text, resources)
    except VoiceError as exc:
        return _voice_error(request, exc)
    if isinstance(audio, bytes):
        return Response(audio, media_type="audio/mpeg", headers=_AUDIO_HEADERS)
    return StreamingResponse(audio, media_type="audio/mpeg", headers=_AUDIO_HEADERS)
