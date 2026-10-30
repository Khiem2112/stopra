"""Ordered external OpenAI-compatible LLM provider configuration.

Operators can reorder or comment out individual entries in ``LLM_PROVIDERS``
to control which external providers are active and their fallback priority
without modifying client or service logic. API keys must live in environment
variables referenced by ``api_key_env`` and must never be hardcoded here.
"""

import os
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Literal

from dotenv import dotenv_values
from pydantic import BaseModel, ConfigDict, Field, field_validator

LLMAPIProtocol = Literal["openai_chat", "bedrock_converse"]


def _read_env_or_dotenv(name: str, default: str = "") -> str:
    env_val = os.getenv(name)
    if env_val is not None and env_val.strip():
        return env_val.strip()

    for candidate in (Path.cwd() / ".env", Path(__file__).resolve().parents[4] / ".env"):
        if candidate.is_file():
            dot_val = dotenv_values(candidate).get(name)
            if dot_val is not None and dot_val.strip():
                return dot_val.strip()
    return default


_AWS_REGION = _read_env_or_dotenv("AWS_REGION", "ap-southeast-1")
_BEDROCK_BASE_URL = (
    _read_env_or_dotenv("BEDROCK_BASE_URL")
    or f"https://bedrock-runtime.{_AWS_REGION}.amazonaws.com"
)
_BEDROCK_MODEL_ID = _read_env_or_dotenv(
    "BEDROCK_MODEL_ID", "global.anthropic.claude-haiku-4-5-20251001-v1:0"
)


def _resolve_bedrock_protocol(base_url: str) -> LLMAPIProtocol:
    explicit_protocol = _read_env_or_dotenv("BEDROCK_API_PROTOCOL")
    if explicit_protocol == "openai_chat":
        return "openai_chat"
    if explicit_protocol == "bedrock_converse":
        return "bedrock_converse"
    normalized = base_url.rstrip("/")
    if "bedrock-mantle" in normalized or normalized.endswith("/v1"):
        return "openai_chat"
    return "bedrock_converse"


_BEDROCK_API_PROTOCOL = _resolve_bedrock_protocol(_BEDROCK_BASE_URL)

LLM_PROVIDERS: list[dict[str, Any]] = [
    {
        "name": "bedrock",
        "base_url": _BEDROCK_BASE_URL,
        "model": _BEDROCK_MODEL_ID,
        "api_key_env": "BEDROCK_API_KEY",
        "api_protocol": _BEDROCK_API_PROTOCOL,
        "timeout_seconds": 8.0,
        "max_retries": 2,
        "retry_backoff_seconds": 0.5,
        "params": {
            "temperature": 0.0,
            "max_tokens": 1024,
        },
    },
    {
        "name": "gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-2.5-flash",
        "api_key_env": "GEMINI_API_KEY",
        "timeout_seconds": 6.0,
        "max_retries": 2,
        "retry_backoff_seconds": 0.5,
        "params": {
            "temperature": 0.0,
            "max_tokens": 1024,
        },
    },
    {
        "name": "openai",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "api_key_env": "OPENAI_API_KEY",
        "timeout_seconds": 6.0,
        "max_retries": 2,
        "retry_backoff_seconds": 0.5,
        "params": {
            "temperature": 0.0,
            "max_tokens": 1024,
        },
    },
    {
        "name": "anthropic",
        "base_url": "https://api.anthropic.com/v1",
        "model": "claude-3-5-haiku-latest",
        "api_key_env": "ANTHROPIC_API_KEY",
        "timeout_seconds": 6.0,
        "max_retries": 2,
        "retry_backoff_seconds": 0.5,
        "params": {
            "temperature": 0.0,
            "max_tokens": 1024,
        },
    },
    {
        "name": "openrouter",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "google/gemini-2.5-flash",
        "api_key_env": "OPENROUTER_API_KEY",
        "timeout_seconds": 8.0,
        "max_retries": 1,
        "retry_backoff_seconds": 0.5,
        "params": {
            "temperature": 0.0,
            "max_tokens": 1024,
        },
    },
]


class LLMProviderConfig(BaseModel):
    """Validated configuration for a single LLM provider."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1)
    base_url: str = Field(min_length=1)
    model: str = Field(min_length=1)
    api_key_env: str = Field(min_length=1)
    api_protocol: LLMAPIProtocol = "openai_chat"
    timeout_seconds: float = Field(gt=0.0, le=60.0)
    max_retries: int = Field(ge=0, le=5)
    retry_backoff_seconds: float = Field(ge=0.0, le=10.0)
    params: dict[str, Any] = Field(default_factory=dict)

    @field_validator("base_url")
    @classmethod
    def normalize_base_url(cls, value: str) -> str:
        normalized = value.rstrip("/")
        if not normalized.startswith(("http://", "https://")):
            raise ValueError("base_url must start with http:// or https://")
        return normalized


def load_active_providers(
    raw_providers: Sequence[Mapping[str, Any] | LLMProviderConfig] | None = None,
) -> list[LLMProviderConfig]:
    """Validate and return ordered active LLM provider configs."""
    source = LLM_PROVIDERS if raw_providers is None else raw_providers
    validated: list[LLMProviderConfig] = []
    for entry in source:
        if isinstance(entry, LLMProviderConfig):
            validated.append(entry)
        else:
            validated.append(LLMProviderConfig.model_validate(entry))
    return validated
