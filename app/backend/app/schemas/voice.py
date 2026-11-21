"""Request and response contracts for the voice endpoints."""

from typing import Literal

from pydantic import BaseModel, Field


class TranscriptionResponse(BaseModel):
    transcript: str
    provider: Literal["elevenlabs"] = "elevenlabs"
    latency_ms: float


class TextToSpeechRequest(BaseModel):
    text: str = Field(max_length=4096)
