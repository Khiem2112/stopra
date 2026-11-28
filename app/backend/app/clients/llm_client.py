"""Provider-agnostic async LLM client for natural-language stop extraction.

Reads ordered OpenAI-compatible provider configurations from
``app.core.llm_providers``, retries transient errors per provider, skips
immediately on permanent failures or missing API keys, enforces an overall
timeout budget, and validates responses against strict coordinate-free schemas.
"""

import asyncio
import json
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any
from urllib.parse import quote

import httpx
import structlog
from pydantic import ValidationError

from app.core.config import settings
from app.core.llm_providers import (
    LLM_PROVIDERS,
    LLMProviderConfig,
    _read_env_or_dotenv,
    load_active_providers,
)
from app.schemas.prompt_parser import (
    MAX_TRIP_STOPS,
    MIN_TRIP_STOPS,
    LLMAddStopParseResult,
    LLMAttemptTrace,
    LLMParseResult,
    ParsedAddStopIntent,
    ParsedTripIntent,
)

logger = structlog.get_logger(__name__)

PERMANENT_HTTP_STATUS_CODES: frozenset[int] = frozenset({400, 401, 403, 404})
TRANSIENT_HTTP_STATUS_CODES: frozenset[int] = frozenset({408, 429})
RESERVED_PAYLOAD_KEYS: frozenset[str] = frozenset({"model", "messages", "response_format"})

SYSTEM_PROMPT = """You are a structured stop-extraction assistant for Stopra in Ho Chi Minh City, Vietnam.
Extract a user's Vietnamese or English trip request into strictly valid JSON matching this schema:
{
  "start": StopIntent | null,
  "stops": [StopIntent, ...],
  "end": StopIntent | null,
  "return_to_start": boolean
}

Each StopIntent object may ONLY contain these fields:
- "kind": one of "current_location", "direct_query", "category_near_landmark"
- "query": string or null (required for "direct_query"; normalized HCMC address or landmark name)
- "category": string or null (required for "category_near_landmark", e.g. "cafe", "gas_station", "pharmacy", "atm", "restaurant", "hospital", "convenience_store")
- "landmark_query": string or null (required for "category_near_landmark", e.g. "Nhà thờ Đức Bà")
- "radius_meters": integer from 100 to 5000 (default 1000)
- "original_text": string or null (original user phrase)

Rules:
- NEVER include latitude, longitude, coordinates, distances, durations, or any extra keys.
- If the user chats in Vietnamese (with or without diacritics), ALWAYS reply using proper Vietnamese with full diacritics (tiếng Việt có dấu) for all Vietnamese text in the response (such as "query", "landmark_query", and "original_text"), and NEVER use unaccented Vietnamese (tiếng Việt không dấu).
- Use "current_location" when the user says they start from their current GPS position (e.g. "vị trí hiện tại", "từ đây", "my location").
- Set "start" to null if the user did not specify a starting point.
- Place intermediate errands in "stops".
- If the user specifies a pinned final destination (e.g. "cuối cùng về Landmark 81"), put it in "end" and set "return_to_start" to false.
- If the user says to return to the start point (e.g. "quay lại điểm xuất phát"), set "return_to_start" to true and "end" to null.
- Return JSON only without markdown prose."""

ADD_STOP_SYSTEM_PROMPT = """You are a structured follow-up stop-insertion assistant for Stopra in Ho Chi Minh City, Vietnam.
Extract a user's Vietnamese or English request to add ONE stop to an existing active route into strictly valid JSON matching this schema:
{
  "intent": "add_stop",
  "stop": StopIntent,
  "position": "before_end" | "before_stop" | "after_stop",
  "reference_stop_query": string | null
}

The StopIntent object may ONLY contain these fields:
- "kind": one of "current_location", "direct_query", "category_near_landmark"
- "query": string or null (required for "direct_query"; normalized HCMC address or landmark name)
- "category": string or null (required for "category_near_landmark", e.g. "cafe", "gas_station", "pharmacy", "atm", "restaurant", "hospital", "convenience_store")
- "landmark_query": string or null (required for "category_near_landmark", e.g. "Nhà thờ Đức Bà")
- "radius_meters": integer from 100 to 5000 (default 1000)
- "original_text": string or null (original user phrase for the new stop)

Rules:
- NEVER include latitude, longitude, coordinates, distances, durations, or any extra keys.
- If the user chats in Vietnamese (with or without diacritics), ALWAYS reply using proper Vietnamese with full diacritics (tiếng Việt có dấu) for all Vietnamese text in the response (such as "query", "landmark_query", "original_text", and "reference_stop_query"), and NEVER use unaccented Vietnamese (tiếng Việt không dấu).
- Use "before_end" and set "reference_stop_query" to null when the user does not name a relative reference stop (e.g. "Ghé Landmark 81 nữa", "Thêm Landmark 81", "Cho ghé thêm Landmark 81").
- Use "before_stop" and put the referenced stop name in "reference_stop_query" when the user says before a stop (e.g. "Ghé Landmark 81 trước khi đến Suối Tiên" -> position: "before_stop", reference_stop_query: "Suối Tiên").
- Use "after_stop" and put the referenced stop name in "reference_stop_query" when the user says after a stop (e.g. "Thêm Bảo tàng Chứng tích Chiến tranh sau Nhà thờ Đức Bà" -> position: "after_stop", reference_stop_query: "Nhà thờ Đức Bà").
- Return JSON only without markdown prose."""


class LLMErrorCode(StrEnum):
    """Domain error codes raised by the LLM stop-extraction client."""

    UNAVAILABLE = "LLM_UNAVAILABLE"
    INVALID_SCHEMA = "LLM_INVALID_SCHEMA"
    STOP_COUNT_OUT_OF_RANGE = "LLM_STOP_COUNT_OUT_OF_RANGE"
    CONFIG_ERROR = "LLM_CONFIG_ERROR"
    EMPTY_PROMPT = "LLM_EMPTY_PROMPT"


_MAX_RAW_RESPONSE_CHARS = 16_000


def _truncate_trace_text(value: str | None, *, api_key: str | None = None) -> str | None:
    if value is None:
        return None
    sanitized = value.replace(api_key, "[REDACTED]") if api_key else value
    if len(sanitized) <= _MAX_RAW_RESPONSE_CHARS:
        return sanitized
    return f"{sanitized[:_MAX_RAW_RESPONSE_CHARS]}... [truncated]"


@dataclass(frozen=True)
class _ParsedPayloadOutcome:
    intent: ParsedTripIntent | ParsedAddStopIntent | None
    raw_content: str | None
    outcome: str
    error_detail: str | None = None


class LLMParserError(Exception):
    """Safe domain error raised when trip prompt parsing cannot complete."""

    def __init__(
        self,
        code: LLMErrorCode | str,
        message: str,
        *,
        status_code: int = 503,
        attempts: Sequence[LLMAttemptTrace] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = message
        self.status_code = status_code
        self.attempts: list[LLMAttemptTrace] = list(attempts) if attempts is not None else []

    def __str__(self) -> str:
        return f"{self.code}: {self.message}"


def _is_transient_status(status_code: int) -> bool:
    return status_code in TRANSIENT_HTTP_STATUS_CODES or 500 <= status_code < 600


def _strip_markdown_fences(content: str) -> str:
    stripped = content.strip()
    if not stripped.startswith("```"):
        return stripped
    lines = stripped.splitlines()
    if len(lines) >= 2 and lines[-1].strip() == "```":
        return "\n".join(lines[1:-1]).strip()
    return stripped


def _extract_message_content(response_body: Any) -> str | None:
    if not isinstance(response_body, dict):
        return None
    choices = response_body.get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first_choice = choices[0]
    if not isinstance(first_choice, dict):
        return None
    message = first_choice.get("message")
    if not isinstance(message, dict):
        return None
    content = message.get("content")
    if isinstance(content, str) and content.strip():
        return content
    return None


def _extract_converse_message_content(response_body: Any) -> str | None:
    if not isinstance(response_body, dict):
        return None
    output = response_body.get("output")
    if not isinstance(output, dict):
        return None
    message = output.get("message")
    if not isinstance(message, dict):
        return None
    content_blocks = message.get("content")
    if not isinstance(content_blocks, list):
        return None
    text_parts = [
        block["text"]
        for block in content_blocks
        if isinstance(block, dict) and isinstance(block.get("text"), str) and block["text"].strip()
    ]
    if not text_parts:
        return None
    return "\n".join(text_parts)


def _build_request_payload(
    provider: LLMProviderConfig,
    user_prompt: str,
    *,
    system_prompt: str = SYSTEM_PROMPT,
) -> dict[str, Any]:
    safe_params = {
        key: value
        for key, value in provider.params.items()
        if key not in RESERVED_PAYLOAD_KEYS
    }
    return {
        **safe_params,
        "model": provider.model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "response_format": {"type": "json_object"},
    }


def _build_converse_request_payload(
    provider: LLMProviderConfig,
    user_prompt: str,
    *,
    system_prompt: str = SYSTEM_PROMPT,
) -> dict[str, Any]:
    inference_config: dict[str, Any] = {}
    if "temperature" in provider.params:
        inference_config["temperature"] = provider.params["temperature"]
    if "max_tokens" in provider.params:
        inference_config["maxTokens"] = provider.params["max_tokens"]
    if "top_p" in provider.params:
        inference_config["topP"] = provider.params["top_p"]

    payload: dict[str, Any] = {
        "system": [{"text": system_prompt}],
        "messages": [
            {"role": "user", "content": [{"text": user_prompt}]},
        ],
    }
    if inference_config:
        payload["inferenceConfig"] = inference_config
    return payload


def _resolve_endpoint_and_payload(
    provider: LLMProviderConfig,
    user_prompt: str,
    *,
    system_prompt: str = SYSTEM_PROMPT,
) -> tuple[str, dict[str, Any]]:
    if provider.api_protocol == "bedrock_converse":
        encoded_model = quote(provider.model, safe="")
        endpoint = f"{provider.base_url}/model/{encoded_model}/converse"
        return endpoint, _build_converse_request_payload(
            provider,
            user_prompt,
            system_prompt=system_prompt,
        )
    return f"{provider.base_url}/chat/completions", _build_request_payload(
        provider,
        user_prompt,
        system_prompt=system_prompt,
    )


def _format_add_stop_user_prompt(
    prompt: str,
    existing_stop_labels: Sequence[str],
) -> str:
    clean_labels = [label.strip() for label in existing_stop_labels if label and label.strip()]
    if not clean_labels:
        return prompt
    route_context = " -> ".join(clean_labels)
    return f"Active route stops (in order): {route_context}\nUser request: {prompt}"


class LLMClient:
    """Async OpenAI-compatible client with per-provider retry and ordered fallback."""

    def __init__(
        self,
        providers: Sequence[Mapping[str, Any] | LLMProviderConfig] | None = None,
        *,
        total_timeout_seconds: float | None = None,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] | None = None,
        clock_fn: Callable[[], float] | None = None,
        env_getter: Callable[[str], str | None] | None = None,
    ) -> None:
        raw_providers = LLM_PROVIDERS if providers is None else providers
        try:
            self._providers = load_active_providers(raw_providers)
        except ValidationError as exc:
            raise LLMParserError(
                code=LLMErrorCode.CONFIG_ERROR,
                message="Invalid LLM provider configuration.",
                status_code=500,
            ) from exc

        resolved_budget = (
            settings.llm_total_timeout_seconds
            if total_timeout_seconds is None
            else total_timeout_seconds
        )
        if resolved_budget <= 0:
            raise LLMParserError(
                code=LLMErrorCode.CONFIG_ERROR,
                message="LLM total timeout budget must be positive.",
                status_code=500,
            )

        self._total_timeout_seconds = resolved_budget
        self._http_client = http_client
        self._sleep_fn = asyncio.sleep if sleep_fn is None else sleep_fn
        self._clock_fn = time.monotonic if clock_fn is None else clock_fn
        self._env_getter = (
            (lambda name: _read_env_or_dotenv(name) or None)
            if env_getter is None
            else env_getter
        )

    @property
    def providers(self) -> tuple[LLMProviderConfig, ...]:
        """Return immutable tuple of active validated provider configurations."""
        return tuple(self._providers)

    async def parse_trip_prompt(
        self,
        prompt: str,
        *,
        request_id: str | None = None,
    ) -> LLMParseResult:
        """Extract a strict ParsedTripIntent across active providers in order."""
        cleaned_prompt = prompt.strip()
        if not cleaned_prompt:
            raise LLMParserError(
                code=LLMErrorCode.EMPTY_PROMPT,
                message="Trip prompt cannot be empty.",
                status_code=422,
            )

        if not self._providers:
            raise LLMParserError(
                code=LLMErrorCode.CONFIG_ERROR,
                message="No active LLM providers are configured.",
                status_code=503,
            )

        if self._http_client is not None:
            result = await self._execute_provider_chain(
                client=self._http_client,
                prompt=cleaned_prompt,
                system_prompt=SYSTEM_PROMPT,
                schema_kind="trip",
                request_id=request_id,
            )
            assert isinstance(result, LLMParseResult)
            return result

        async with httpx.AsyncClient() as transient_client:
            result = await self._execute_provider_chain(
                client=transient_client,
                prompt=cleaned_prompt,
                system_prompt=SYSTEM_PROMPT,
                schema_kind="trip",
                request_id=request_id,
            )
            assert isinstance(result, LLMParseResult)
            return result

    async def parse_add_stop_prompt(
        self,
        prompt: str,
        *,
        existing_stop_labels: Sequence[str] = (),
        request_id: str | None = None,
    ) -> LLMAddStopParseResult:
        """Extract a strict ParsedAddStopIntent across active providers in order."""
        cleaned_prompt = prompt.strip()
        if not cleaned_prompt:
            raise LLMParserError(
                code=LLMErrorCode.EMPTY_PROMPT,
                message="Add-stop prompt cannot be empty.",
                status_code=422,
            )

        if not self._providers:
            raise LLMParserError(
                code=LLMErrorCode.CONFIG_ERROR,
                message="No active LLM providers are configured.",
                status_code=503,
            )

        formatted_prompt = _format_add_stop_user_prompt(cleaned_prompt, existing_stop_labels)
        if self._http_client is not None:
            result = await self._execute_provider_chain(
                client=self._http_client,
                prompt=formatted_prompt,
                system_prompt=ADD_STOP_SYSTEM_PROMPT,
                schema_kind="add_stop",
                request_id=request_id,
            )
            assert isinstance(result, LLMAddStopParseResult)
            return result

        async with httpx.AsyncClient() as transient_client:
            result = await self._execute_provider_chain(
                client=transient_client,
                prompt=formatted_prompt,
                system_prompt=ADD_STOP_SYSTEM_PROMPT,
                schema_kind="add_stop",
                request_id=request_id,
            )
            assert isinstance(result, LLMAddStopParseResult)
            return result

    async def _execute_provider_chain(
        self,
        *,
        client: httpx.AsyncClient,
        prompt: str,
        system_prompt: str,
        schema_kind: str,
        request_id: str | None,
    ) -> LLMParseResult | LLMAddStopParseResult:
        started_at = self._clock_fn()
        deadline = started_at + self._total_timeout_seconds
        attempted_invalid_schema = 0
        attempted_unavailable = 0
        budget_exhausted = False
        attempts: list[LLMAttemptTrace] = []

        for provider in self._providers:
            if deadline - self._clock_fn() <= 0:
                budget_exhausted = True
                logger.warning(
                    "llm_total_timeout_exhausted",
                    provider=provider.name,
                    request_id=request_id,
                )
                break

            api_key = self._env_getter(provider.api_key_env)
            if not api_key or not api_key.strip():
                logger.warning(
                    "llm_provider_skipped",
                    provider=provider.name,
                    api_key_env=provider.api_key_env,
                    reason="missing_api_key",
                    request_id=request_id,
                )
                attempts.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=0,
                        outcome="skipped_missing_key",
                        error_detail=f"Missing {provider.api_key_env}",
                    )
                )
                continue

            outcome, result = await self._call_single_provider(
                client=client,
                provider=provider,
                api_key=api_key.strip(),
                prompt=prompt,
                system_prompt=system_prompt,
                schema_kind=schema_kind,
                started_at=started_at,
                deadline=deadline,
                request_id=request_id,
                attempts_out=attempts,
            )
            if result is not None:
                return result
            if outcome == "invalid_schema":
                attempted_invalid_schema += 1
            elif outcome == "budget_exhausted":
                budget_exhausted = True
                break
            else:
                attempted_unavailable += 1

        if budget_exhausted:
            raise LLMParserError(
                code=LLMErrorCode.UNAVAILABLE,
                message="Trip parser timed out. Please try again or add stops manually.",
                status_code=503,
                attempts=attempts,
            )

        if attempted_invalid_schema > 0 and attempted_unavailable == 0:
            raise LLMParserError(
                code=LLMErrorCode.INVALID_SCHEMA,
                message="AI parser returned an invalid stop structure. Please rephrase or add stops manually.",
                status_code=502,
                attempts=attempts,
            )

        raise LLMParserError(
            code=LLMErrorCode.UNAVAILABLE,
            message="AI trip parser is currently unavailable. Please try again or add stops manually.",
            status_code=503,
            attempts=attempts,
        )

    async def _call_single_provider(
        self,
        *,
        client: httpx.AsyncClient,
        provider: LLMProviderConfig,
        api_key: str,
        prompt: str,
        system_prompt: str,
        schema_kind: str,
        started_at: float,
        deadline: float,
        request_id: str | None,
        attempts_out: list[LLMAttemptTrace],
    ) -> tuple[str, LLMParseResult | LLMAddStopParseResult | None]:
        endpoint, payload = _resolve_endpoint_and_payload(
            provider,
            prompt,
            system_prompt=system_prompt,
        )
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }

        for attempt in range(provider.max_retries + 1):
            remaining = deadline - self._clock_fn()
            if remaining <= 0:
                logger.warning(
                    "llm_total_timeout_exhausted",
                    provider=provider.name,
                    attempt=attempt,
                    request_id=request_id,
                )
                attempts_out.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=attempt,
                        outcome="budget_exhausted",
                    )
                )
                return ("budget_exhausted", None)

            request_timeout = min(provider.timeout_seconds, remaining)
            attempt_started = self._clock_fn()
            try:
                response = await client.post(
                    endpoint,
                    headers=headers,
                    json=payload,
                    timeout=httpx.Timeout(request_timeout),
                )
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                attempt_latency_ms = round(
                    max(0.0, (self._clock_fn() - attempt_started) * 1000.0), 2
                )
                logger.warning(
                    "llm_provider_transient_error",
                    provider=provider.name,
                    attempt=attempt,
                    max_retries=provider.max_retries,
                    error_type=type(exc).__name__,
                    request_id=request_id,
                )
                attempts_out.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=attempt,
                        outcome="transport_error",
                        error_detail=type(exc).__name__,
                        latency_ms=attempt_latency_ms,
                    )
                )
                if attempt < provider.max_retries:
                    slept = await self._sleep_before_retry(
                        provider=provider,
                        attempt=attempt,
                        deadline=deadline,
                        request_id=request_id,
                    )
                    if not slept:
                        return ("budget_exhausted", None)
                    continue
                return ("unavailable", None)

            attempt_latency_ms = round(max(0.0, (self._clock_fn() - attempt_started) * 1000.0), 2)
            status_code = response.status_code
            if status_code in PERMANENT_HTTP_STATUS_CODES or (
                400 <= status_code < 500 and not _is_transient_status(status_code)
            ):
                logger.warning(
                    "llm_provider_permanent_error",
                    provider=provider.name,
                    status_code=status_code,
                    request_id=request_id,
                )
                attempts_out.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=attempt,
                        outcome="http_error",
                        http_status=status_code,
                        error_detail=f"HTTP {status_code}",
                        latency_ms=attempt_latency_ms,
                    )
                )
                return ("unavailable", None)

            if _is_transient_status(status_code):
                logger.warning(
                    "llm_provider_transient_http",
                    provider=provider.name,
                    status_code=status_code,
                    attempt=attempt,
                    max_retries=provider.max_retries,
                    request_id=request_id,
                )
                attempts_out.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=attempt,
                        outcome="http_error",
                        http_status=status_code,
                        error_detail=f"HTTP {status_code}",
                        latency_ms=attempt_latency_ms,
                    )
                )
                if attempt < provider.max_retries:
                    slept = await self._sleep_before_retry(
                        provider=provider,
                        attempt=attempt,
                        deadline=deadline,
                        request_id=request_id,
                    )
                    if not slept:
                        return ("budget_exhausted", None)
                    continue
                return ("unavailable", None)

            if not (200 <= status_code < 300):
                logger.warning(
                    "llm_provider_unexpected_status",
                    provider=provider.name,
                    status_code=status_code,
                    request_id=request_id,
                )
                attempts_out.append(
                    LLMAttemptTrace(
                        provider=provider.name,
                        model=provider.model,
                        attempt=attempt,
                        outcome="http_error",
                        http_status=status_code,
                        error_detail=f"HTTP {status_code}",
                        latency_ms=attempt_latency_ms,
                    )
                )
                return ("unavailable", None)

            parse_outcome = self._parse_response_payload(
                response=response,
                provider=provider,
                schema_kind=schema_kind,
                request_id=request_id,
            )
            redacted_raw = _truncate_trace_text(parse_outcome.raw_content, api_key=api_key)
            attempts_out.append(
                LLMAttemptTrace(
                    provider=provider.name,
                    model=provider.model,
                    attempt=attempt,
                    outcome=parse_outcome.outcome,
                    http_status=status_code,
                    raw_response_text=redacted_raw,
                    error_detail=parse_outcome.error_detail,
                    latency_ms=attempt_latency_ms,
                )
            )
            if parse_outcome.outcome == "stop_count_out_of_range":
                raise LLMParserError(
                    code=LLMErrorCode.STOP_COUNT_OUT_OF_RANGE,
                    message=(
                        f"A trip must contain between {MIN_TRIP_STOPS} and "
                        f"{MAX_TRIP_STOPS} stops."
                    ),
                    status_code=422,
                    attempts=attempts_out,
                )
            if parse_outcome.intent is None:
                return ("invalid_schema", None)

            latency_ms = round(max(0.0, (self._clock_fn() - started_at) * 1000.0), 2)
            if isinstance(parse_outcome.intent, ParsedAddStopIntent):
                logger.info(
                    "llm_add_stop_parse_succeeded",
                    provider=provider.name,
                    model=provider.model,
                    position=parse_outcome.intent.position,
                    latency_ms=latency_ms,
                    request_id=request_id,
                )
                return (
                    "ok",
                    LLMAddStopParseResult(
                        intent=parse_outcome.intent,
                        provider_name=provider.name,
                        model=provider.model,
                        latency_ms=latency_ms,
                        raw_response=redacted_raw,
                        attempts=list(attempts_out),
                    ),
                )

            logger.info(
                "llm_parse_succeeded",
                provider=provider.name,
                model=provider.model,
                stop_count=parse_outcome.intent.total_stop_count,
                latency_ms=latency_ms,
                request_id=request_id,
            )
            return (
                "ok",
                LLMParseResult(
                    intent=parse_outcome.intent,
                    provider_name=provider.name,
                    model=provider.model,
                    latency_ms=latency_ms,
                    raw_response=redacted_raw,
                    attempts=list(attempts_out),
                ),
            )

        return ("unavailable", None)

    async def _sleep_before_retry(
        self,
        *,
        provider: LLMProviderConfig,
        attempt: int,
        deadline: float,
        request_id: str | None,
    ) -> bool:
        remaining = deadline - self._clock_fn()
        if remaining <= 0:
            logger.warning(
                "llm_total_timeout_exhausted",
                provider=provider.name,
                attempt=attempt,
                request_id=request_id,
            )
            return False

        delay = provider.retry_backoff_seconds * (2**attempt)
        if delay > 0:
            if delay >= remaining:
                logger.warning(
                    "llm_total_timeout_exhausted",
                    provider=provider.name,
                    attempt=attempt,
                    request_id=request_id,
                )
                return False
            await self._sleep_fn(delay)

        return (deadline - self._clock_fn()) > 0

    def _parse_response_payload(
        self,
        *,
        response: httpx.Response,
        provider: LLMProviderConfig,
        schema_kind: str,
        request_id: str | None,
    ) -> _ParsedPayloadOutcome:
        try:
            response_body = response.json()
        except ValueError:
            logger.warning(
                "llm_provider_invalid_json_envelope",
                provider=provider.name,
                request_id=request_id,
            )
            return _ParsedPayloadOutcome(
                intent=None,
                raw_content=None,
                outcome="invalid_json_envelope",
                error_detail="Response body is not valid JSON.",
            )

        raw_content = (
            _extract_converse_message_content(response_body)
            if provider.api_protocol == "bedrock_converse"
            else _extract_message_content(response_body)
        )
        if raw_content is None:
            logger.warning(
                "llm_provider_empty_content",
                provider=provider.name,
                request_id=request_id,
            )
            return _ParsedPayloadOutcome(
                intent=None,
                raw_content=None,
                outcome="empty_content",
                error_detail="Provider returned no assistant message content.",
            )

        cleaned_content = _strip_markdown_fences(raw_content)
        try:
            structured_payload = json.loads(cleaned_content)
        except ValueError as exc:
            logger.warning(
                "llm_provider_invalid_json_content",
                provider=provider.name,
                request_id=request_id,
            )
            return _ParsedPayloadOutcome(
                intent=None,
                raw_content=raw_content,
                outcome="invalid_json_content",
                error_detail=str(exc),
            )

        try:
            parsed: ParsedTripIntent | ParsedAddStopIntent = (
                ParsedAddStopIntent.model_validate(structured_payload)
                if schema_kind == "add_stop"
                else ParsedTripIntent.model_validate(structured_payload)
            )
            return _ParsedPayloadOutcome(
                intent=parsed,
                raw_content=raw_content,
                outcome="ok",
            )
        except ValidationError as exc:
            errors = exc.errors()
            if errors and all(err.get("type") == "stop_count_out_of_range" for err in errors):
                logger.info(
                    "llm_stop_count_out_of_range",
                    provider=provider.name,
                    request_id=request_id,
                )
                return _ParsedPayloadOutcome(
                    intent=None,
                    raw_content=raw_content,
                    outcome="stop_count_out_of_range",
                    error_detail=str(exc),
                )

            error_types = [str(err.get("type", "unknown")) for err in errors]
            logger.warning(
                "llm_provider_schema_validation_failed",
                provider=provider.name,
                error_types=error_types,
                request_id=request_id,
            )
            return _ParsedPayloadOutcome(
                intent=None,
                raw_content=raw_content,
                outcome="schema_validation_failed",
                error_detail=", ".join(error_types),
            )
