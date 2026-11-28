"""Unit tests for LLM natural-language stop parser schemas and client."""

import json
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from app.clients.llm_client import (
    ADD_STOP_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    LLMClient,
    LLMErrorCode,
    LLMParserError,
)
from app.core.llm_providers import LLM_PROVIDERS, load_active_providers
from app.schemas.prompt_parser import ParsedAddStopIntent, ParsedStopIntent, ParsedTripIntent


def _openai_json_response(payload: dict[str, Any], status_code: int = 200) -> httpx.Response:
    return httpx.Response(
        status_code=status_code,
        json={
            "id": "chatcmpl-test",
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                }
            ],
        },
    )


def _make_provider(
    name: str,
    base_url: str,
    api_key_env: str,
    *,
    timeout_seconds: float = 4.0,
    max_retries: int = 2,
    retry_backoff_seconds: float = 0.25,
) -> dict[str, Any]:
    return {
        "name": name,
        "base_url": base_url,
        "model": f"{name}-model",
        "api_key_env": api_key_env,
        "timeout_seconds": timeout_seconds,
        "max_retries": max_retries,
        "retry_backoff_seconds": retry_backoff_seconds,
        "params": {"temperature": 0.0, "max_tokens": 512},
    }


def test_default_llm_providers_validate_cleanly() -> None:
    active = load_active_providers(LLM_PROVIDERS)
    assert len(active) >= 4
    names = [provider.name for provider in active]
    assert "bedrock" in names
    assert "gemini" in names
    assert "openai" in names
    bedrock_provider = next(provider for provider in active if provider.name == "bedrock")
    assert bedrock_provider.api_protocol in ("bedrock_converse", "openai_chat")
    for provider in active:
        assert provider.api_key_env.endswith("_API_KEY")
        assert provider.base_url.startswith("https://")


def test_schema_rejects_fabricated_coordinates() -> None:
    with pytest.raises(ValidationError) as exc_info:
        ParsedTripIntent.model_validate(
            {
                "start": {
                    "kind": "direct_query",
                    "query": "79 Tạ Hiện, Cát Lái, Thủ Đức",
                    "lat": 10.77,
                    "lng": 106.70,
                },
                "stops": [
                    {
                        "kind": "direct_query",
                        "query": "120 Nguyễn Huệ, Quận 1",
                    }
                ],
                "end": None,
                "return_to_start": False,
            }
        )

    error_types = {err["type"] for err in exc_info.value.errors()}
    assert "extra_forbidden" in error_types


def test_schema_enforces_kind_specific_required_fields() -> None:
    with pytest.raises(ValidationError):
        ParsedStopIntent(kind="direct_query", query=None)

    with pytest.raises(ValidationError):
        ParsedStopIntent(kind="category_near_landmark", category="cafe", landmark_query=None)

    with pytest.raises(ValidationError):
        ParsedStopIntent(kind="category_near_landmark", category=None, landmark_query="Chợ Bến Thành")


def test_schema_enforces_min_and_max_stop_counts() -> None:
    with pytest.raises(ValidationError) as under_exc:
        ParsedTripIntent.model_validate(
            {
                "start": {"kind": "direct_query", "query": "79 Tạ Hiện"},
                "stops": [],
                "end": None,
                "return_to_start": False,
            }
        )
    assert under_exc.value.errors()[0]["type"] == "stop_count_out_of_range"

    too_many_stops = [
        {"kind": "direct_query", "query": f"Stop {index}, Quận 1"} for index in range(14)
    ]
    with pytest.raises(ValidationError) as over_exc:
        ParsedTripIntent.model_validate(
            {
                "start": {"kind": "direct_query", "query": "79 Tạ Hiện"},
                "stops": too_many_stops,
                "end": {"kind": "direct_query", "query": "Landmark 81"},
                "return_to_start": False,
            }
        )
    assert over_exc.value.errors()[0]["type"] == "stop_count_out_of_range"

    exact_max_stops = [
        {"kind": "direct_query", "query": f"Stop {index}, Quận 1"} for index in range(13)
    ]
    valid_trip = ParsedTripIntent.model_validate(
        {
            "start": {"kind": "direct_query", "query": "79 Tạ Hiện"},
            "stops": exact_max_stops,
            "end": {"kind": "direct_query", "query": "Landmark 81"},
            "return_to_start": False,
        }
    )
    assert valid_trip.total_stop_count == 15


async def test_parse_messy_vietnamese_prompt_extracts_all_stop_kinds() -> None:
    expected_payload = {
        "start": {
            "kind": "direct_query",
            "query": "79 Tạ Hiện, Cát Lái, Thủ Đức",
            "original_text": "79 Tạ Hiện Cát Lái",
        },
        "stops": [
            {
                "kind": "category_near_landmark",
                "category": "cafe",
                "landmark_query": "Nhà thờ Đức Bà",
                "radius_meters": 1000,
                "original_text": "cà phê gần Nhà thờ Đức Bà",
            },
            {
                "kind": "direct_query",
                "query": "120 Nguyễn Huệ, Quận 1",
                "original_text": "120 Nguyễn Huệ",
            },
            {
                "kind": "direct_query",
                "query": "45 Võ Văn Tần, Quận 3",
                "original_text": "45 Võ Văn Tần",
            },
        ],
        "end": {
            "kind": "direct_query",
            "query": "Landmark 81, Bình Thạnh",
            "original_text": "Landmark 81",
        },
        "return_to_start": False,
    }

    captured_auth_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_auth_headers.append(request.headers["Authorization"])
        assert str(request.url) == "https://primary.test/v1/chat/completions"
        return _openai_json_response(expected_payload)

    providers = [_make_provider("gemini", "https://primary.test/v1", "TEST_GEMINI_KEY")]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "secret-key-1" if name == "TEST_GEMINI_KEY" else None,
        )
        result = await client.parse_trip_prompt(
            "Xuất phát từ 79 Tạ Hiện Cát Lái, ghé cà phê gần Nhà thờ Đức Bà, "
            "qua 120 Nguyễn Huệ và 45 Võ Văn Tần, cuối cùng về Landmark 81",
            request_id="req-vn-01",
        )

    assert captured_auth_headers == ["Bearer secret-key-1"]
    assert result.provider_name == "gemini"
    assert result.model == "gemini-model"
    assert result.intent.start is not None
    assert result.intent.start.kind == "direct_query"
    assert result.intent.start.query == "79 Tạ Hiện, Cát Lái, Thủ Đức"
    assert len(result.intent.stops) == 3
    assert result.intent.stops[0].kind == "category_near_landmark"
    assert result.intent.stops[0].category == "cafe"
    assert result.intent.stops[0].landmark_query == "Nhà thờ Đức Bà"
    assert result.intent.end is not None
    assert result.intent.end.query == "Landmark 81, Bình Thạnh"
    assert result.intent.total_stop_count == 5


async def test_parse_current_location_and_return_to_start() -> None:
    payload = {
        "start": {
            "kind": "current_location",
            "original_text": "vị trí hiện tại",
        },
        "stops": [
            {
                "kind": "direct_query",
                "query": "Chợ Bến Thành, Quận 1",
                "original_text": "Chợ Bến Thành",
            },
            {
                "kind": "category_near_landmark",
                "category": "gas_station",
                "landmark_query": "Hàng Xanh",
                "radius_meters": 1200,
                "original_text": "cây xăng gần Hàng Xanh",
            },
        ],
        "end": None,
        "return_to_start": True,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        return _openai_json_response(payload)

    providers = [_make_provider("openai", "https://openai.test/v1", "TEST_OPENAI_KEY")]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "secret-openai" if name == "TEST_OPENAI_KEY" else None,
        )
        result = await client.parse_trip_prompt(
            "Đi từ vị trí hiện tại, ghé Chợ Bến Thành, đổ xăng gần Hàng Xanh rồi quay lại điểm xuất phát"
        )

    assert result.intent.start is not None
    assert result.intent.start.kind == "current_location"
    assert result.intent.end is None
    assert result.intent.return_to_start is True
    assert result.intent.total_stop_count == 3


async def test_client_rejects_fabricated_coordinates_from_llm_response() -> None:
    fabricated_payload = {
        "start": {
            "kind": "direct_query",
            "query": "120 Nguyễn Huệ",
            "lat": 10.774,
            "lng": 106.703,
        },
        "stops": [
            {"kind": "direct_query", "query": "Landmark 81"},
        ],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        return _openai_json_response(fabricated_payload)

    providers = [_make_provider("gemini", "https://primary.test/v1", "TEST_GEMINI_KEY")]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Từ 120 Nguyễn Huệ đến Landmark 81")

    assert exc_info.value.code == LLMErrorCode.INVALID_SCHEMA


async def test_client_raises_stop_count_error_for_single_stop_prompt() -> None:
    single_stop_payload = {
        "start": {"kind": "direct_query", "query": "120 Nguyễn Huệ"},
        "stops": [],
        "end": None,
        "return_to_start": False,
    }
    call_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        return _openai_json_response(single_stop_payload)

    providers = [
        _make_provider("gemini", "https://primary.test/v1", "KEY_1"),
        _make_provider("openai", "https://secondary.test/v1", "KEY_2"),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Chỉ đến 120 Nguyễn Huệ")

    assert exc_info.value.code == LLMErrorCode.STOP_COUNT_OUT_OF_RANGE
    assert call_count == 1


async def test_transient_errors_retry_and_succeed_within_provider() -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleep_delays.append(delay)

    valid_payload = {
        "start": {"kind": "direct_query", "query": "120 Nguyễn Huệ"},
        "stops": [{"kind": "direct_query", "query": "Landmark 81"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(status_code=429, json={"error": "rate_limited"})
        if attempts == 2:
            raise httpx.ReadTimeout("simulated timeout")
        return _openai_json_response(valid_payload)

    providers = [
        _make_provider(
            "gemini",
            "https://primary.test/v1",
            "KEY_1",
            max_retries=2,
            retry_backoff_seconds=0.5,
        )
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            sleep_fn=fake_sleep,
            env_getter=lambda _: "secret-key",
        )
        result = await client.parse_trip_prompt("Từ 120 Nguyễn Huệ qua Landmark 81")

    assert attempts == 3
    assert sleep_delays == [0.5, 1.0]
    assert result.provider_name == "gemini"
    assert result.intent.total_stop_count == 2


async def test_permanent_error_and_missing_key_skip_immediately_to_next_provider() -> None:
    called_hosts: list[str] = []
    sleep_calls: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleep_calls.append(delay)

    valid_payload = {
        "start": {"kind": "direct_query", "query": "79 Tạ Hiện"},
        "stops": [{"kind": "direct_query", "query": "Chợ Bến Thành"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        called_hosts.append(request.url.host)
        if request.url.host == "second.test":
            return httpx.Response(status_code=401, json={"error": "invalid_api_key"})
        return _openai_json_response(valid_payload)

    providers = [
        _make_provider("missing_key_provider", "https://first.test/v1", "MISSING_KEY", max_retries=2),
        _make_provider("unauthorized_provider", "https://second.test/v1", "KEY_2", max_retries=2),
        _make_provider("healthy_provider", "https://third.test/v1", "KEY_3", max_retries=2),
    ]
    env_map = {"KEY_2": "bad-key", "KEY_3": "good-key"}

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            sleep_fn=fake_sleep,
            env_getter=env_map.get,
        )
        result = await client.parse_trip_prompt("Từ 79 Tạ Hiện qua Chợ Bến Thành")

    assert called_hosts == ["second.test", "third.test"]
    assert sleep_calls == []
    assert result.provider_name == "healthy_provider"


async def test_exhausted_retries_on_primary_fall_back_to_secondary_provider() -> None:
    host_attempts: dict[str, int] = {"primary.test": 0, "secondary.test": 0}
    sleep_delays: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleep_delays.append(delay)

    valid_payload = {
        "start": {"kind": "direct_query", "query": "120 Nguyễn Huệ"},
        "stops": [{"kind": "direct_query", "query": "45 Võ Văn Tần"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        host_attempts[host] += 1
        if host == "primary.test":
            return httpx.Response(status_code=503, json={"error": "overloaded"})
        return _openai_json_response(valid_payload)

    providers = [
        _make_provider(
            "gemini",
            "https://primary.test/v1",
            "KEY_1",
            max_retries=2,
            retry_backoff_seconds=0.2,
        ),
        _make_provider(
            "openai",
            "https://secondary.test/v1",
            "KEY_2",
            max_retries=1,
            retry_backoff_seconds=0.2,
        ),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            sleep_fn=fake_sleep,
            env_getter=lambda _: "valid-key",
        )
        result = await client.parse_trip_prompt("Từ 120 Nguyễn Huệ đến 45 Võ Văn Tần")

    assert host_attempts == {"primary.test": 3, "secondary.test": 1}
    assert sleep_delays == [0.2, 0.4]
    assert result.provider_name == "openai"


async def test_total_failure_raises_clean_error_without_leaking_api_keys(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_one = "sk-super-secret-primary-99999"
    secret_two = "sk-super-secret-secondary-88888"

    async def fake_sleep(_: float) -> None:
        return None

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "primary.test":
            return httpx.Response(status_code=503, text=f"Upstream failure for {secret_one}")
        return httpx.Response(status_code=403, text=f"Forbidden for {secret_two}")

    providers = [
        _make_provider("gemini", "https://primary.test/v1", "KEY_1", max_retries=1),
        _make_provider("openai", "https://secondary.test/v1", "KEY_2", max_retries=1),
    ]
    env_map = {"KEY_1": secret_one, "KEY_2": secret_two}

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            sleep_fn=fake_sleep,
            env_getter=env_map.get,
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Từ 120 Nguyễn Huệ đến Landmark 81")

    assert exc_info.value.code == LLMErrorCode.UNAVAILABLE
    error_text = f"{exc_info.value} {exc_info.value.message}"
    assert secret_one not in error_text
    assert secret_two not in error_text
    assert secret_one not in caplog.text
    assert secret_two not in caplog.text


async def test_overall_timeout_budget_stops_further_retries_and_fallbacks() -> None:
    now = 100.0
    call_count = 0

    def fake_clock() -> float:
        return now

    async def fake_sleep(delay: float) -> None:
        nonlocal now
        now += delay

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal now, call_count
        call_count += 1
        now += 3.0
        return httpx.Response(status_code=503, json={"error": "slow_upstream"})

    providers = [
        _make_provider(
            "gemini",
            "https://primary.test/v1",
            "KEY_1",
            timeout_seconds=4.0,
            max_retries=2,
            retry_backoff_seconds=1.5,
        ),
        _make_provider(
            "openai",
            "https://secondary.test/v1",
            "KEY_2",
            timeout_seconds=4.0,
            max_retries=1,
            retry_backoff_seconds=1.0,
        ),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            total_timeout_seconds=4.0,
            http_client=http_client,
            sleep_fn=fake_sleep,
            clock_fn=fake_clock,
            env_getter=lambda _: "secret-key",
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Từ 120 Nguyễn Huệ qua Chợ Bến Thành")

    assert exc_info.value.code == LLMErrorCode.UNAVAILABLE
    assert call_count == 1


async def test_skipped_missing_key_does_not_mask_invalid_schema_error() -> None:
    fabricated_payload = {
        "start": {
            "kind": "direct_query",
            "query": "120 Nguyễn Huệ",
            "latitude": 10.77,
        },
        "stops": [{"kind": "direct_query", "query": "Landmark 81"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        return _openai_json_response(fabricated_payload)

    providers = [
        _make_provider("gemini", "https://first.test/v1", "MISSING_KEY"),
        _make_provider("openai", "https://second.test/v1", "ACTIVE_KEY"),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "secret-key" if name == "ACTIVE_KEY" else None,
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Từ 120 Nguyễn Huệ đến Landmark 81")

    assert exc_info.value.code == LLMErrorCode.INVALID_SCHEMA


async def test_invalid_schema_on_primary_falls_back_to_secondary_with_fenced_json_and_nulls() -> (
    None
):
    valid_payload = {
        "start": {
            "kind": "direct_query",
            "query": "79 Tạ Hiện",
            "radius_meters": None,
        },
        "stops": None,
        "end": {
            "kind": "direct_query",
            "query": "Landmark 81",
            "radius_meters": None,
        },
        "return_to_start": None,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "primary.test":
            return httpx.Response(
                status_code=200,
                json={"choices": [{"message": {"content": "not valid json"}}]},
            )
        fenced = f"```json\n{json.dumps(valid_payload)}\n```"
        return httpx.Response(
            status_code=200,
            json={"choices": [{"message": {"content": fenced}}]},
        )

    providers = [
        _make_provider("gemini", "https://primary.test/v1", "KEY_1"),
        _make_provider("openai", "https://secondary.test/v1", "KEY_2"),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        result = await client.parse_trip_prompt("Từ 79 Tạ Hiện đến Landmark 81")

    assert result.provider_name == "openai"
    assert result.intent.start is not None
    assert result.intent.start.radius_meters == 1000
    assert result.intent.stops == []
    assert result.intent.return_to_start is False
    assert result.intent.total_stop_count == 2


async def test_empty_prompt_and_invalid_config_raise_domain_errors() -> None:
    with pytest.raises(LLMParserError) as config_exc:
        LLMClient(providers=[_make_provider("bad", "ftp://invalid.test", "KEY_1")])
    assert config_exc.value.code == LLMErrorCode.CONFIG_ERROR

    client = LLMClient(providers=[_make_provider("gemini", "https://primary.test/v1", "KEY_1")])
    with pytest.raises(LLMParserError) as empty_exc:
        await client.parse_trip_prompt("   ")
    assert empty_exc.value.code == LLMErrorCode.EMPTY_PROMPT

    with pytest.raises(ValidationError):
        ParsedTripIntent.model_validate(
            {
                "start": {"kind": "current_location"},
                "stops": [{"kind": "direct_query", "query": "120 Nguyễn Huệ"}],
                "end": {"kind": "direct_query", "query": "Landmark 81"},
                "return_to_start": True,
            }
        )


async def test_gemini_request_includes_accented_vietnamese_system_prompt() -> None:
    captured_payloads: list[dict[str, Any]] = []
    valid_payload = {
        "start": {"kind": "direct_query", "query": "Nhà thờ Đức Bà"},
        "stops": [{"kind": "direct_query", "query": "Chợ Bến Thành"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return _openai_json_response(valid_payload)

    providers = [_make_provider("gemini", "https://primary.test/v1", "TEST_GEMINI_KEY")]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "secret-key" if name == "TEST_GEMINI_KEY" else None,
        )
        await client.parse_trip_prompt("Từ Nhà thờ Đức Bà đến Chợ Bến Thành")

    assert len(captured_payloads) == 1
    system_message = captured_payloads[0]["messages"][0]
    assert system_message["role"] == "system"
    assert system_message["content"] == SYSTEM_PROMPT
    assert "tiếng Việt có dấu" in SYSTEM_PROMPT
    assert "tiếng Việt không dấu" in SYSTEM_PROMPT


def _converse_json_response(
    payload: dict[str, Any], *, status_code: int = 200, fenced: bool = False
) -> httpx.Response:
    raw_text = json.dumps(payload, ensure_ascii=False)
    if fenced:
        raw_text = f"```json\n{raw_text}\n```"
    return httpx.Response(
        status_code=status_code,
        json={
            "output": {
                "message": {
                    "role": "assistant",
                    "content": [{"text": raw_text}],
                }
            },
            "stopReason": "end_turn",
        },
    )


async def test_bedrock_converse_protocol_builds_converse_request_and_parses_response() -> None:
    expected_payload = {
        "start": {"kind": "current_location", "original_text": "vị trí hiện tại"},
        "stops": [
            {
                "kind": "category_near_landmark",
                "category": "cafe",
                "landmark_query": "Nhà thờ Đức Bà",
                "radius_meters": 1000,
                "original_text": "quán cafe gần Nhà thờ Đức Bà",
            }
        ],
        "end": {"kind": "direct_query", "query": "Landmark 81", "original_text": "Landmark 81"},
        "return_to_start": False,
    }
    captured_urls: list[str] = []
    captured_auth_headers: list[str] = []
    captured_bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_urls.append(str(request.url))
        captured_auth_headers.append(request.headers["Authorization"])
        captured_bodies.append(json.loads(request.content.decode("utf-8")))
        return _converse_json_response(expected_payload, fenced=True)

    providers = [
        {
            "name": "bedrock",
            "base_url": "https://bedrock-runtime.ap-southeast-1.amazonaws.com",
            "model": "global.anthropic.claude-haiku-4-5-20251001-v1:0",
            "api_key_env": "TEST_BEDROCK_KEY",
            "api_protocol": "bedrock_converse",
            "timeout_seconds": 8.0,
            "max_retries": 1,
            "retry_backoff_seconds": 0.25,
            "params": {"temperature": 0.0, "max_tokens": 1024, "top_p": 0.9},
        }
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "bedrock-token" if name == "TEST_BEDROCK_KEY" else None,
        )
        result = await client.parse_trip_prompt(
            "Đi từ vị trí hiện tại, ghé quán cafe gần Nhà thờ Đức Bà rồi về Landmark 81"
        )

    assert captured_urls == [
        (
            "https://bedrock-runtime.ap-southeast-1.amazonaws.com/model/"
            "global.anthropic.claude-haiku-4-5-20251001-v1%3A0/converse"
        )
    ]
    assert captured_auth_headers == ["Bearer bedrock-token"]
    assert captured_bodies[0] == {
        "system": [{"text": SYSTEM_PROMPT}],
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "text": (
                            "Đi từ vị trí hiện tại, ghé quán cafe gần Nhà thờ Đức Bà "
                            "rồi về Landmark 81"
                        )
                    }
                ],
            }
        ],
        "inferenceConfig": {
            "temperature": 0.0,
            "maxTokens": 1024,
            "topP": 0.9,
        },
    }
    assert result.provider_name == "bedrock"
    assert result.model == "global.anthropic.claude-haiku-4-5-20251001-v1:0"
    assert result.intent.total_stop_count == 3


async def test_bedrock_converse_permanent_error_falls_back_to_openai_provider() -> None:
    valid_payload = {
        "start": {"kind": "direct_query", "query": "Chợ Bến Thành"},
        "stops": [{"kind": "direct_query", "query": "Landmark 81"}],
        "end": None,
        "return_to_start": False,
    }
    called_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called_paths.append(request.url.raw_path.decode("ascii"))
        if request.url.host == "bedrock.test":
            return httpx.Response(status_code=404, json={"message": "use case missing"})
        return _openai_json_response(valid_payload)

    providers = [
        {
            "name": "bedrock",
            "base_url": "https://bedrock.test",
            "model": "global.anthropic.claude-haiku-4-5-20251001-v1:0",
            "api_key_env": "KEY_1",
            "api_protocol": "bedrock_converse",
            "timeout_seconds": 4.0,
            "max_retries": 2,
            "retry_backoff_seconds": 0.2,
            "params": {"temperature": 0.0, "max_tokens": 1024},
        },
        _make_provider("gemini", "https://gemini.test/v1", "KEY_2"),
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        result = await client.parse_trip_prompt("Từ Chợ Bến Thành đến Landmark 81")

    assert called_paths == [
        "/model/global.anthropic.claude-haiku-4-5-20251001-v1%3A0/converse",
        "/v1/chat/completions",
    ]
    assert result.provider_name == "gemini"
    assert result.intent.total_stop_count == 2


def test_add_stop_schema_rejects_fabricated_coordinates_and_missing_reference() -> None:
    with pytest.raises(ValidationError) as coord_exc:
        ParsedAddStopIntent.model_validate(
            {
                "intent": "add_stop",
                "stop": {
                    "kind": "direct_query",
                    "query": "Landmark 81",
                    "lat": 10.7949,
                    "lng": 106.7219,
                },
                "position": "before_end",
                "reference_stop_query": None,
            }
        )
    assert "extra_forbidden" in {err["type"] for err in coord_exc.value.errors()}

    with pytest.raises(ValidationError):
        ParsedAddStopIntent.model_validate(
            {
                "intent": "add_stop",
                "stop": {"kind": "direct_query", "query": "Landmark 81"},
                "position": "before_stop",
                "reference_stop_query": None,
            }
        )

    defaulted = ParsedAddStopIntent.model_validate(
        {
            "intent": "add_stop",
            "stop": {"kind": "direct_query", "query": "Landmark 81"},
            "position": None,
            "reference_stop_query": "Suối Tiên",
        }
    )
    assert defaulted.position == "before_end"
    assert defaulted.reference_stop_query is None


async def test_parse_add_stop_prompt_extracts_relative_and_default_positions() -> None:
    captured_payloads: list[dict[str, Any]] = []
    responses = [
        {
            "intent": "add_stop",
            "stop": {
                "kind": "direct_query",
                "query": "Landmark 81",
                "original_text": "Landmark 81",
            },
            "position": "before_stop",
            "reference_stop_query": "Suối Tiên",
        },
        {
            "intent": "add_stop",
            "stop": {
                "kind": "direct_query",
                "query": "Landmark 81",
                "original_text": "Landmark 81",
            },
            "position": "before_end",
            "reference_stop_query": None,
        },
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return _openai_json_response(responses[len(captured_payloads) - 1])

    providers = [_make_provider("gemini", "https://primary.test/v1", "TEST_GEMINI_KEY")]
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda name: "secret-key" if name == "TEST_GEMINI_KEY" else None,
        )
        before_result = await client.parse_add_stop_prompt(
            "Ghé Landmark 81 trước khi đến Suối Tiên",
            existing_stop_labels=["Chợ Bến Thành", "Suối Tiên"],
            request_id="req-add-1",
        )
        default_result = await client.parse_add_stop_prompt(
            "Ghé Landmark 81 nữa",
            existing_stop_labels=["Chợ Bến Thành", "Suối Tiên"],
            request_id="req-add-2",
        )

    assert len(captured_payloads) == 2
    assert captured_payloads[0]["messages"][0]["content"] == ADD_STOP_SYSTEM_PROMPT
    assert "Chợ Bến Thành -> Suối Tiên" in captured_payloads[0]["messages"][1]["content"]
    assert "10." not in captured_payloads[0]["messages"][1]["content"]

    assert before_result.intent.intent == "add_stop"
    assert before_result.intent.stop.query == "Landmark 81"
    assert before_result.intent.position == "before_stop"
    assert before_result.intent.reference_stop_query == "Suối Tiên"

    assert default_result.intent.position == "before_end"
    assert default_result.intent.reference_stop_query is None


async def test_parse_add_stop_prompt_rejects_coordinates_and_handles_outage() -> None:
    def fabricated_handler(request: httpx.Request) -> httpx.Response:
        return _openai_json_response(
            {
                "intent": "add_stop",
                "stop": {"kind": "direct_query", "query": "Landmark 81", "lat": 10.79},
                "position": "before_end",
                "reference_stop_query": None,
            }
        )

    providers = [_make_provider("gemini", "https://primary.test/v1", "KEY_1", max_retries=0)]
    async with httpx.AsyncClient(transport=httpx.MockTransport(fabricated_handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_add_stop_prompt("Ghé Landmark 81 nữa")
    assert exc_info.value.code == LLMErrorCode.INVALID_SCHEMA

    def outage_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code=503, text="Upstream down")

    async with httpx.AsyncClient(transport=httpx.MockTransport(outage_handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key",
        )
        with pytest.raises(LLMParserError) as outage_exc:
            await client.parse_add_stop_prompt("Ghé Landmark 81 nữa")
    assert outage_exc.value.code == LLMErrorCode.UNAVAILABLE

