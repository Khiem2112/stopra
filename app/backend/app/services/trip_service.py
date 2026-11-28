"""End-to-end trip planning orchestration across LLM parsing, PostGIS, OSRM, Redis, and DB."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Sequence
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.llm_client import LLMClient, LLMParserError
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.metrics import MetricsRegistry
from app.repositories.agent_log_repository import AgentLogRepository
from app.repositories.trip_repository import PersistedTripRecord, TripRepository
from app.schemas.admin_logs import AgentLogLLMStatus, AgentLogTripStatus
from app.schemas.geocoding import GeocodeSearchResult
from app.schemas.prompt_parser import (
    MAX_TRIP_STOPS,
    AddStopPosition,
    LLMAttemptTrace,
    LLMParseResult,
    ParsedStopIntent,
)
from app.schemas.routing import RoutableStop, RoutePlanResult
from app.schemas.trip import (
    AddStopToRouteRequest,
    AddStopToRouteResponse,
    CoordinateInput,
    ExplicitStopInput,
    InsertionPositionOption,
    PlacementClarificationInfo,
    ResolvedStopDraft,
    TripPlanRequest,
    TripPlanResponse,
    UnresolvedStopInfo,
)
from app.services.geocoding_service import GeocodingService, normalize_vietnamese_query
from app.services.routing_service import RoutingValidationError, haversine_distance_meters

logger = structlog.get_logger(__name__)

_AMBIGUOUS_CONFIDENCE_GAP = 0.05
_AMBIGUOUS_DUPLICATE_DISTANCE_METERS = 150.0


class MaxTripStopsExceededError(RoutingValidationError):
    """Raised when inserting a stop would exceed the maximum allowed trip stop count."""


def _build_route_cache_key(
    stops: Sequence[RoutableStop],
    *,
    pin_end: bool,
    roundtrip: bool,
    preserve_order: bool,
) -> str:
    payload = {
        "stops": [
            {
                "id": stop.id,
                "lat": round(stop.lat, 6),
                "lng": round(stop.lng, 6),
                "is_start": stop.is_start,
                "is_end": stop.is_end,
            }
            for stop in stops
        ],
        "pin_end": pin_end,
        "roundtrip": roundtrip,
        "preserve_order": preserve_order,
    }
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return f"route:v1:{digest}"


def _resolved_to_routable(draft: ResolvedStopDraft) -> RoutableStop:
    return RoutableStop(
        id=draft.id,
        label=draft.label,
        lat=draft.lat,
        lng=draft.lng,
        is_start=draft.is_start,
        is_end=draft.is_end,
        confidence=draft.confidence,
        source=draft.source,
        address=draft.address,
    )


def _extract_last_raw_response(attempts: Sequence[LLMAttemptTrace]) -> str | None:
    for item in reversed(attempts):
        if item.raw_response_text:
            return item.raw_response_text
    return None


def _extract_last_provider_and_model(
    attempts: Sequence[LLMAttemptTrace],
) -> tuple[str | None, str | None]:
    for item in reversed(attempts):
        if item.outcome != "skipped_missing_key":
            return (item.provider, item.model)
    return (None, None)


def _is_ambiguous_direct_geocode(search_result: GeocodeSearchResult) -> bool:
    if not search_result.resolved or search_result.best_match is None:
        return False
    if search_result.needs_disambiguation:
        return True
    if len(search_result.candidates) < 2:
        return False

    first = search_result.best_match
    runner_up = next(
        (
            candidate
            for candidate in search_result.candidates
            if candidate.id != first.id
            or candidate.lat != first.lat
            or candidate.lng != first.lng
        ),
        None,
    )
    if runner_up is None:
        return False

    confidence_gap = first.confidence - runner_up.confidence
    same_name = normalize_vietnamese_query(first.name) == normalize_vietnamese_query(runner_up.name)
    distance_apart = haversine_distance_meters(first.lat, first.lng, runner_up.lat, runner_up.lng)
    if (
        same_name
        and confidence_gap <= _AMBIGUOUS_CONFIDENCE_GAP
        and distance_apart > _AMBIGUOUS_DUPLICATE_DISTANCE_METERS
    ):
        return True
    return first.confidence < 0.85 and confidence_gap <= _AMBIGUOUS_CONFIDENCE_GAP


def _match_reference_stop_indices(
    current_stops: Sequence[RoutableStop],
    reference_query: str,
) -> list[int]:
    norm_ref = normalize_vietnamese_query(reference_query)
    if not norm_ref:
        return []

    norm_labels = [normalize_vietnamese_query(stop.label) for stop in current_stops]
    exact_matches = [idx for idx, label in enumerate(norm_labels) if label == norm_ref]
    if exact_matches:
        return exact_matches

    if len(norm_ref) >= 2:
        substring_matches = [
            idx
            for idx, label in enumerate(norm_labels)
            if norm_ref in label or (len(label) >= 2 and label in norm_ref)
        ]
        if substring_matches:
            return substring_matches

    ref_tokens = set(norm_ref.split())
    if ref_tokens:
        token_matches = [
            idx
            for idx, label in enumerate(norm_labels)
            if ref_tokens.issubset(set(label.split()))
        ]
        if token_matches:
            return token_matches

    return []


def _build_placement_options(
    current_stops: Sequence[RoutableStop],
) -> list[InsertionPositionOption]:
    options: list[InsertionPositionOption] = []
    for idx in range(1, len(current_stops)):
        prev_label = current_stops[idx - 1].label
        next_label = current_stops[idx].label
        options.append(
            InsertionPositionOption(
                insert_index=idx,
                label=f"Sau {prev_label} · Trước {next_label}",
            )
        )
    return options


def _resolve_insert_position(
    current_stops: Sequence[RoutableStop],
    *,
    position: AddStopPosition,
    reference_stop_query: str | None,
) -> tuple[int | None, PlacementClarificationInfo | None]:
    if position == "before_end":
        return (len(current_stops) - 1, None)

    options = _build_placement_options(current_stops)
    ref_text = (reference_stop_query or "").strip()
    matched_indices = _match_reference_stop_indices(current_stops, ref_text)

    if not matched_indices:
        return (
            None,
            PlacementClarificationInfo(
                reason="reference_not_found",
                reference_query=ref_text or None,
                requested_position=position,
                message=(
                    f"Không tìm thấy điểm tham chiếu '{ref_text}' trong lộ trình hiện tại. "
                    "Vui lòng chọn vị trí chèn bên dưới."
                ),
                matched_stop_ids=[],
                options=options,
            ),
        )

    if len(matched_indices) > 1:
        matched_ids = [current_stops[idx].id for idx in matched_indices]
        return (
            None,
            PlacementClarificationInfo(
                reason="reference_ambiguous",
                reference_query=ref_text or None,
                requested_position=position,
                message=(
                    f"Mốc '{ref_text}' khớp với nhiều điểm trong lộ trình hiện tại. "
                    "Vui lòng chọn chính xác vị trí muốn chèn."
                ),
                matched_stop_ids=matched_ids,
                options=options,
            ),
        )

    ref_idx = matched_indices[0]
    ref_stop = current_stops[ref_idx]
    if position == "before_stop" and ref_idx == 0:
        return (
            None,
            PlacementClarificationInfo(
                reason="reference_conflict_start",
                reference_query=ref_text or ref_stop.label,
                requested_position=position,
                message=(
                    f"Không thể chèn trước điểm xuất phát '{ref_stop.label}' vì lộ trình giữ nguyên "
                    "điểm đầu và điểm cuối. Vui lòng chọn vị trí chèn hợp lệ bên dưới."
                ),
                matched_stop_ids=[ref_stop.id],
                options=options,
            ),
        )

    if position == "after_stop" and ref_idx == len(current_stops) - 1:
        return (
            None,
            PlacementClarificationInfo(
                reason="reference_conflict_end",
                reference_query=ref_text or ref_stop.label,
                requested_position=position,
                message=(
                    f"Không thể chèn sau điểm cuối '{ref_stop.label}' vì lộ trình giữ nguyên "
                    "điểm đầu và điểm cuối. Vui lòng chọn vị trí chèn hợp lệ bên dưới."
                ),
                matched_stop_ids=[ref_stop.id],
                options=options,
            ),
        )

    insert_index = ref_idx if position == "before_stop" else ref_idx + 1
    return (insert_index, None)


def _allocate_unique_stop_id(base_id: str, existing_ids: set[str]) -> str:
    candidate = base_id.strip() or "stop-added"
    if candidate not in existing_ids:
        return candidate
    suffix = 2
    while f"{candidate}-{suffix}" in existing_ids:
        suffix += 1
    return f"{candidate}-{suffix}"


class TripService:
    """Coordinates LLM stop extraction, PostGIS resolution, OSRM routing, and trip persistence."""

    def __init__(
        self,
        *,
        session: AsyncSession,
        geocoding_service: GeocodingService,
        routing_service: Any,
        trip_repository: TripRepository,
        llm_client: LLMClient,
        redis_client: RedisCacheClient | None = None,
        metrics: MetricsRegistry | None = None,
        route_cache_ttl_seconds: int | None = None,
        agent_log_repository: AgentLogRepository | None = None,
    ) -> None:
        self._session = session
        self._geocoding_service = geocoding_service
        self._routing_service = routing_service
        self._trip_repository = trip_repository
        self._llm_client = llm_client
        self._redis_client = redis_client
        self._metrics = metrics
        self._route_cache_ttl_seconds = (
            route_cache_ttl_seconds
            if route_cache_ttl_seconds is not None
            else settings.route_cache_ttl_seconds
        )
        self._agent_log_repository = agent_log_repository

    async def plan_trip(
        self,
        request: TripPlanRequest,
        *,
        request_id: str,
    ) -> TripPlanResponse:
        """Execute the full multi-stop planning pipeline with graceful degraded fallbacks."""
        total_started = time.perf_counter()
        stage_timings_ms: dict[str, float] = {
            "llm_parse": 0.0,
            "geocode": 0.0,
            "routing": 0.0,
            "db_persist": 0.0,
        }
        llm_provider: str | None = None
        parse_result: LLMParseResult | None = None
        pin_end = bool(request.pin_end) if request.pin_end is not None else False
        return_to_start = request.return_to_start

        resolved_drafts: list[ResolvedStopDraft] = []
        unresolved_stops: list[UnresolvedStopInfo] = []

        if request.prompt is not None:
            llm_started = time.perf_counter()
            if self._metrics is not None:
                self._metrics.record_llm_parse_call()
            try:
                parse_result = await self._llm_client.parse_trip_prompt(
                    request.prompt,
                    request_id=request_id,
                )
            except LLMParserError as exc:
                llm_elapsed = round((time.perf_counter() - llm_started) * 1000.0, 2)
                stage_timings_ms["llm_parse"] = llm_elapsed
                if self._metrics is not None:
                    self._metrics.record_llm_parse_failure()
                    self._metrics.record_stage_duration("llm_parse", llm_elapsed)
                failed_provider, failed_model = _extract_last_provider_and_model(exc.attempts)
                await self._record_agent_log_safely(
                    request_id=request_id,
                    trip_id=None,
                    raw_prompt=request.prompt,
                    has_current_location=request.current_location is not None,
                    llm_status="error",
                    llm_provider=failed_provider,
                    llm_model=failed_model,
                    llm_latency_ms=llm_elapsed,
                    raw_llm_response=_extract_last_raw_response(exc.attempts),
                    parsed_intent=None,
                    attempts=exc.attempts,
                    trip_status="llm_error",
                    resolved_stops=[],
                    unresolved_stops=[],
                    error_code=exc.code,
                    error_message=exc.message,
                )
                raise

            llm_elapsed = round((time.perf_counter() - llm_started) * 1000.0, 2)
            stage_timings_ms["llm_parse"] = llm_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("llm_parse", llm_elapsed)

            llm_provider = parse_result.provider_name
            intent = parse_result.intent
            return_to_start = return_to_start or intent.return_to_start
            if request.pin_end is None:
                pin_end = intent.end is not None

            geocode_started = time.perf_counter()
            resolved_drafts, unresolved_stops = await self._resolve_prompt_intent(
                start_intent=intent.start,
                middle_intents=intent.stops,
                end_intent=intent.end,
                current_location=request.current_location,
                request_id=request_id,
            )
            geocode_elapsed = round((time.perf_counter() - geocode_started) * 1000.0, 2)
            stage_timings_ms["geocode"] = geocode_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("geocode", geocode_elapsed)
        else:
            geocode_started = time.perf_counter()
            resolved_drafts, unresolved_stops = await self._resolve_explicit_stops(
                request.stops or [],
                request_id=request_id,
            )
            geocode_elapsed = round((time.perf_counter() - geocode_started) * 1000.0, 2)
            stage_timings_ms["geocode"] = geocode_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("geocode", geocode_elapsed)

        # End any read transaction opened by geocoding before making external OSRM HTTP calls.
        await self._release_read_transaction()

        if unresolved_stops:
            if request.prompt is not None and parse_result is not None:
                await self._record_agent_log_safely(
                    request_id=request_id,
                    trip_id=None,
                    raw_prompt=request.prompt,
                    has_current_location=request.current_location is not None,
                    llm_status="ok",
                    llm_provider=parse_result.provider_name,
                    llm_model=parse_result.model,
                    llm_latency_ms=parse_result.latency_ms,
                    raw_llm_response=parse_result.raw_response,
                    parsed_intent=parse_result.intent.model_dump(mode="json"),
                    attempts=parse_result.attempts,
                    trip_status="needs_disambiguation",
                    resolved_stops=[item.model_dump(mode="json") for item in resolved_drafts],
                    unresolved_stops=[item.model_dump(mode="json") for item in unresolved_stops],
                )
            total_elapsed = round((time.perf_counter() - total_started) * 1000.0, 2)
            if self._metrics is not None:
                self._metrics.record_trip_plan("unresolved")
            logger.info(
                "trip_plan_needs_disambiguation",
                request_id=request_id,
                resolved_count=len(resolved_drafts),
                unresolved_count=len(unresolved_stops),
                duration_ms=total_elapsed,
            )
            return TripPlanResponse(
                status="needs_disambiguation",
                trip_id=None,
                stops=[],
                resolved_stops=resolved_drafts,
                unresolved_stops=unresolved_stops,
                total_distance_meters=0.0,
                total_duration_seconds=0.0,
                geometry=None,
                legs=[],
                routing_mode=None,
                warning=(
                    "Some stops could not be matched cleanly in Ho Chi Minh City. "
                    "Please pick a candidate or tap a location on the map."
                ),
                cache_hit=False,
                duration_ms=total_elapsed,
                stage_timings_ms=stage_timings_ms,
                llm_provider=llm_provider,
                request_id=request_id,
                created_at=None,
            )

        routable_stops = [_resolved_to_routable(draft) for draft in resolved_drafts]
        routing_started = time.perf_counter()
        try:
            route_result, route_cache_hit = await self._route_with_cache(
                routable_stops,
                pin_end=pin_end,
                roundtrip=return_to_start,
                preserve_order=request.preserve_order,
                request_id=request_id,
            )
        except RoutingValidationError as exc:
            if request.prompt is not None and parse_result is not None:
                await self._record_agent_log_safely(
                    request_id=request_id,
                    trip_id=None,
                    raw_prompt=request.prompt,
                    has_current_location=request.current_location is not None,
                    llm_status="ok",
                    llm_provider=parse_result.provider_name,
                    llm_model=parse_result.model,
                    llm_latency_ms=parse_result.latency_ms,
                    raw_llm_response=parse_result.raw_response,
                    parsed_intent=parse_result.intent.model_dump(mode="json"),
                    attempts=parse_result.attempts,
                    trip_status="routing_error",
                    resolved_stops=[item.model_dump(mode="json") for item in resolved_drafts],
                    unresolved_stops=[],
                    error_code="INVALID_TRIP_STOPS",
                    error_message=str(exc),
                )
            raise
        routing_elapsed = round((time.perf_counter() - routing_started) * 1000.0, 2)
        stage_timings_ms["routing"] = routing_elapsed
        if self._metrics is not None:
            self._metrics.record_stage_duration("routing", routing_elapsed)
            self._metrics.record_trip_plan(route_result.routing_mode)

        persist_started = time.perf_counter()
        persisted = await self._trip_repository.create_trip(
            raw_prompt=request.prompt,
            routing_mode=route_result.routing_mode,
            total_distance_meters=route_result.total_distance_meters,
            total_duration_seconds=route_result.total_duration_seconds,
            stops=route_result.ordered_stops,
            geometry=route_result.geometry,
        )
        persist_elapsed = round((time.perf_counter() - persist_started) * 1000.0, 2)
        stage_timings_ms["db_persist"] = persist_elapsed
        if self._metrics is not None:
            self._metrics.record_stage_duration("db_persist", persist_elapsed)

        if request.prompt is not None and parse_result is not None:
            await self._record_agent_log_safely(
                request_id=request_id,
                trip_id=persisted.id,
                raw_prompt=request.prompt,
                has_current_location=request.current_location is not None,
                llm_status="ok",
                llm_provider=parse_result.provider_name,
                llm_model=parse_result.model,
                llm_latency_ms=parse_result.latency_ms,
                raw_llm_response=parse_result.raw_response,
                parsed_intent=parse_result.intent.model_dump(mode="json"),
                attempts=parse_result.attempts,
                trip_status="planned",
                resolved_stops=[item.model_dump(mode="json") for item in resolved_drafts],
                unresolved_stops=[],
            )

        total_elapsed = round((time.perf_counter() - total_started) * 1000.0, 2)
        logger.info(
            "trip_plan_completed",
            request_id=request_id,
            trip_id=str(persisted.id),
            stop_count=len(route_result.ordered_stops),
            routing_mode=route_result.routing_mode,
            cache_hit=route_cache_hit,
            duration_ms=total_elapsed,
            stage_timings_ms=stage_timings_ms,
        )
        return TripPlanResponse(
            status="planned",
            trip_id=persisted.id,
            stops=route_result.ordered_stops,
            resolved_stops=[],
            unresolved_stops=[],
            total_distance_meters=route_result.total_distance_meters,
            total_duration_seconds=route_result.total_duration_seconds,
            geometry=route_result.geometry,
            legs=route_result.legs,
            routing_mode=route_result.routing_mode,
            warning=route_result.warning,
            cache_hit=route_cache_hit,
            duration_ms=total_elapsed,
            stage_timings_ms=stage_timings_ms,
            llm_provider=llm_provider,
            request_id=request_id,
            created_at=persisted.created_at,
        )

    async def get_trip(self, trip_id: UUID) -> PersistedTripRecord | None:
        """Retrieve a previously persisted trip by UUID."""
        return await self._trip_repository.get_trip_by_id(trip_id)

    async def add_stop_to_route(
        self,
        request: AddStopToRouteRequest,
        *,
        request_id: str,
    ) -> AddStopToRouteResponse:
        """Insert a single stop into an active route while preserving existing stops and order."""
        total_started = time.perf_counter()
        stage_timings_ms: dict[str, float] = {
            "llm_parse": 0.0,
            "geocode": 0.0,
            "routing": 0.0,
        }

        if len(request.current_stops) >= MAX_TRIP_STOPS:
            raise MaxTripStopsExceededError(
                f"Lộ trình đã đạt giới hạn tối đa {MAX_TRIP_STOPS} điểm dừng. "
                "Vui lòng bỏ bớt điểm trước khi thêm điểm mới."
            )

        llm_provider: str | None = None
        insert_index: int | None = request.insert_index
        placement_clarification: PlacementClarificationInfo | None = None
        resolved_new_stop: ResolvedStopDraft | None = None
        unresolved_new_stop: UnresolvedStopInfo | None = None

        if request.prompt is not None:
            llm_started = time.perf_counter()
            if self._metrics is not None:
                self._metrics.record_llm_parse_call()
            try:
                add_parse = await self._llm_client.parse_add_stop_prompt(
                    request.prompt,
                    existing_stop_labels=[stop.label for stop in request.current_stops],
                    request_id=request_id,
                )
            except LLMParserError:
                llm_elapsed = round((time.perf_counter() - llm_started) * 1000.0, 2)
                stage_timings_ms["llm_parse"] = llm_elapsed
                if self._metrics is not None:
                    self._metrics.record_llm_parse_failure()
                    self._metrics.record_stage_duration("llm_parse", llm_elapsed)
                raise

            llm_elapsed = round((time.perf_counter() - llm_started) * 1000.0, 2)
            stage_timings_ms["llm_parse"] = llm_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("llm_parse", llm_elapsed)

            llm_provider = add_parse.provider_name
            parsed_intent = add_parse.intent

            if insert_index is None:
                insert_index, placement_clarification = _resolve_insert_position(
                    request.current_stops,
                    position=parsed_intent.position,
                    reference_stop_query=parsed_intent.reference_stop_query,
                )

            geocode_started = time.perf_counter()
            resolved_new_stop, unresolved_new_stop = await self._resolve_single_add_stop_intent(
                intent=parsed_intent.stop,
                current_location=request.current_location,
                request_id=request_id,
            )
            geocode_elapsed = round((time.perf_counter() - geocode_started) * 1000.0, 2)
            stage_timings_ms["geocode"] = geocode_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("geocode", geocode_elapsed)
        else:
            assert request.new_stop is not None
            if insert_index is None:
                insert_index = len(request.current_stops) - 1

            geocode_started = time.perf_counter()
            resolved_new_stop, unresolved_new_stop = await self._resolve_explicit_add_stop(
                request.new_stop,
                request_id=request_id,
            )
            geocode_elapsed = round((time.perf_counter() - geocode_started) * 1000.0, 2)
            stage_timings_ms["geocode"] = geocode_elapsed
            if self._metrics is not None:
                self._metrics.record_stage_duration("geocode", geocode_elapsed)

        # End any read transaction opened by geocoding before making external OSRM HTTP calls.
        await self._release_read_transaction()

        if placement_clarification is not None:
            total_elapsed = round((time.perf_counter() - total_started) * 1000.0, 2)
            logger.info(
                "trip_add_stop_needs_placement_clarification",
                request_id=request_id,
                reason=placement_clarification.reason,
                duration_ms=total_elapsed,
            )
            return AddStopToRouteResponse(
                status="needs_placement_clarification",
                warning=placement_clarification.message,
                duration_ms=total_elapsed,
                stage_timings_ms=stage_timings_ms,
                llm_provider=llm_provider,
                request_id=request_id,
                resolved_new_stop=resolved_new_stop,
                unresolved_stop=unresolved_new_stop,
                placement_clarification=placement_clarification,
            )

        if unresolved_new_stop is not None or resolved_new_stop is None:
            total_elapsed = round((time.perf_counter() - total_started) * 1000.0, 2)
            if self._metrics is not None:
                self._metrics.record_trip_plan("unresolved")
            logger.info(
                "trip_add_stop_needs_disambiguation",
                request_id=request_id,
                reason=unresolved_new_stop.reason if unresolved_new_stop else "not_found",
                duration_ms=total_elapsed,
            )
            return AddStopToRouteResponse(
                status="needs_disambiguation",
                warning=(
                    unresolved_new_stop.message
                    if unresolved_new_stop is not None
                    else "Không thể xác định tọa độ điểm mới. Vui lòng chọn gợi ý hoặc chạm trên bản đồ."
                ),
                duration_ms=total_elapsed,
                stage_timings_ms=stage_timings_ms,
                llm_provider=llm_provider,
                request_id=request_id,
                inserted_index=insert_index,
                unresolved_stop=unresolved_new_stop,
            )

        assert insert_index is not None
        existing_ids = {stop.id for stop in request.current_stops}
        new_stop_id = _allocate_unique_stop_id(resolved_new_stop.id, existing_ids)
        new_routable = RoutableStop(
            id=new_stop_id,
            label=resolved_new_stop.label,
            lat=resolved_new_stop.lat,
            lng=resolved_new_stop.lng,
            is_start=False,
            is_end=False,
            confidence=resolved_new_stop.confidence,
            source=resolved_new_stop.source,
            address=resolved_new_stop.address,
        )

        # Preserve every existing stop's ID, coordinates, and metadata while keeping start/end fixed.
        preserved_existing = [
            stop.model_copy(
                update={
                    "is_start": idx == 0,
                    "is_end": idx == len(request.current_stops) - 1,
                }
            )
            for idx, stop in enumerate(request.current_stops)
        ]
        updated_stops = [
            *preserved_existing[:insert_index],
            new_routable,
            *preserved_existing[insert_index:],
        ]

        routing_started = time.perf_counter()
        route_result, route_cache_hit = await self._route_with_cache(
            updated_stops,
            pin_end=True,
            roundtrip=False,
            preserve_order=True,
            request_id=request_id,
        )
        routing_elapsed = round((time.perf_counter() - routing_started) * 1000.0, 2)
        stage_timings_ms["routing"] = routing_elapsed
        if self._metrics is not None:
            self._metrics.record_stage_duration("routing", routing_elapsed)
            self._metrics.record_trip_plan(route_result.routing_mode)

        total_elapsed = round((time.perf_counter() - total_started) * 1000.0, 2)
        logger.info(
            "trip_add_stop_completed",
            request_id=request_id,
            stop_count=len(route_result.ordered_stops),
            inserted_index=insert_index,
            added_stop_id=new_routable.id,
            routing_mode=route_result.routing_mode,
            cache_hit=route_cache_hit,
            duration_ms=total_elapsed,
            stage_timings_ms=stage_timings_ms,
        )
        return AddStopToRouteResponse(
            status="planned",
            stops=route_result.ordered_stops,
            total_distance_meters=route_result.total_distance_meters,
            total_duration_seconds=route_result.total_duration_seconds,
            geometry=route_result.geometry,
            legs=route_result.legs,
            routing_mode=route_result.routing_mode,
            warning=route_result.warning,
            cache_hit=route_cache_hit,
            duration_ms=total_elapsed,
            stage_timings_ms=stage_timings_ms,
            llm_provider=llm_provider,
            request_id=request_id,
            inserted_index=insert_index,
            added_stop_id=new_routable.id,
        )

    async def _resolve_single_add_stop_intent(
        self,
        *,
        intent: ParsedStopIntent,
        current_location: CoordinateInput | None,
        request_id: str,
    ) -> tuple[ResolvedStopDraft | None, UnresolvedStopInfo | None]:
        stop_id = "stop-added"
        if intent.kind == "direct_query":
            return await self._resolve_direct_query_strict(
                stop_id=stop_id,
                query=intent.query or "",
                display_fallback=intent.original_text or intent.query or "",
                request_id=request_id,
            )

        resolved_list: list[ResolvedStopDraft] = []
        unresolved_list: list[UnresolvedStopInfo] = []
        await self._resolve_single_intent(
            stop_id=stop_id,
            intent=intent,
            is_start=False,
            is_end=False,
            current_location=current_location,
            resolved_out=resolved_list,
            unresolved_out=unresolved_list,
            request_id=request_id,
        )
        return (
            resolved_list[0] if resolved_list else None,
            unresolved_list[0] if unresolved_list else None,
        )

    async def _resolve_explicit_add_stop(
        self,
        stop: ExplicitStopInput,
        *,
        request_id: str,
    ) -> tuple[ResolvedStopDraft | None, UnresolvedStopInfo | None]:
        stop_id = stop.id or "stop-added"
        if stop.lat is not None and stop.lng is not None:
            return (
                ResolvedStopDraft(
                    id=stop_id,
                    label=stop.label or stop.address or "Điểm dừng mới",
                    lat=stop.lat,
                    lng=stop.lng,
                    is_start=False,
                    is_end=False,
                    confidence=stop.confidence if stop.confidence is not None else 1.0,
                    source=stop.source or "map_pin",
                    address=stop.address,
                ),
                None,
            )

        if stop.query is not None:
            return await self._resolve_direct_query_strict(
                stop_id=stop_id,
                query=stop.query,
                display_fallback=stop.label or stop.query,
                request_id=request_id,
            )

        resolved_list: list[ResolvedStopDraft] = []
        unresolved_list: list[UnresolvedStopInfo] = []
        if stop.category is not None and stop.landmark_query is not None:
            await self._resolve_nearby_category(
                stop_id=stop_id,
                category=stop.category,
                landmark_query=stop.landmark_query,
                radius_meters=stop.radius_meters,
                original_text=stop.label or f"{stop.category} near {stop.landmark_query}",
                is_start=False,
                is_end=False,
                resolved_out=resolved_list,
                unresolved_out=unresolved_list,
                request_id=request_id,
            )
        return (
            resolved_list[0] if resolved_list else None,
            unresolved_list[0] if unresolved_list else None,
        )

    async def _resolve_direct_query_strict(
        self,
        *,
        stop_id: str,
        query: str,
        display_fallback: str,
        request_id: str,
    ) -> tuple[ResolvedStopDraft | None, UnresolvedStopInfo | None]:
        search_result = await self._geocoding_service.search_place(
            query,
            limit=5,
            request_id=request_id,
        )
        if self._metrics is not None:
            self._metrics.record_geocode_request(cache_hit=search_result.cache_hit)

        if not search_result.resolved or search_result.best_match is None:
            return (
                None,
                UnresolvedStopInfo(
                    stop_id=stop_id,
                    original_query=display_fallback,
                    reason="not_found",
                    message=(
                        f"Không tìm thấy địa điểm phù hợp cho '{display_fallback}' tại TP.HCM. "
                        "Bạn có thể chọn gợi ý gần nhất hoặc chạm trên bản đồ."
                    ),
                    is_start=False,
                    is_end=False,
                    candidates=search_result.candidates,
                ),
            )

        if _is_ambiguous_direct_geocode(search_result):
            return (
                None,
                UnresolvedStopInfo(
                    stop_id=stop_id,
                    original_query=display_fallback,
                    reason="ambiguous",
                    message=(
                        f"Có nhiều địa điểm trùng hoặc gần giống '{display_fallback}'. "
                        "Vui lòng chọn đúng địa điểm hoặc chạm trên bản đồ."
                    ),
                    is_start=False,
                    is_end=False,
                    candidates=search_result.candidates,
                ),
            )

        match = search_result.best_match
        return (
            ResolvedStopDraft(
                id=f"place-{match.id}" if match.id is not None else stop_id,
                label=match.name or display_fallback,
                lat=match.lat,
                lng=match.lng,
                is_start=False,
                is_end=False,
                confidence=match.confidence,
                source=match.source,
                address=match.address,
            ),
            None,
        )

    async def _release_read_transaction(self) -> None:
        in_tx = getattr(self._session, "in_transaction", None)
        if callable(in_tx) and in_tx():
            await self._session.rollback()

    async def _record_agent_log_safely(
        self,
        *,
        request_id: str,
        trip_id: UUID | None,
        raw_prompt: str,
        has_current_location: bool,
        llm_status: AgentLogLLMStatus,
        llm_provider: str | None,
        llm_model: str | None,
        llm_latency_ms: float,
        raw_llm_response: str | None,
        parsed_intent: dict[str, Any] | None,
        attempts: Sequence[LLMAttemptTrace],
        trip_status: AgentLogTripStatus,
        resolved_stops: Sequence[dict[str, Any]],
        unresolved_stops: Sequence[dict[str, Any]],
        error_code: str | None = None,
        error_message: str | None = None,
    ) -> None:
        if self._agent_log_repository is None:
            return
        try:
            await self._agent_log_repository.create_log(
                request_id=request_id,
                trip_id=trip_id,
                raw_prompt=raw_prompt,
                has_current_location=has_current_location,
                llm_status=llm_status,
                llm_provider=llm_provider,
                llm_model=llm_model,
                llm_latency_ms=llm_latency_ms,
                raw_llm_response=raw_llm_response,
                parsed_intent=parsed_intent,
                attempts=attempts,
                trip_status=trip_status,
                resolved_stops=resolved_stops,
                unresolved_stops=unresolved_stops,
                error_code=error_code,
                error_message=error_message,
            )
        except (SQLAlchemyError, OSError, TimeoutError, ValueError) as exc:
            await self._release_read_transaction()
            logger.warning(
                "agent_log_persist_failed",
                request_id=request_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )

    async def _route_with_cache(
        self,
        stops: Sequence[RoutableStop],
        *,
        pin_end: bool,
        roundtrip: bool,
        preserve_order: bool,
        request_id: str,
    ) -> tuple[RoutePlanResult, bool]:
        cache_key = _build_route_cache_key(
            stops,
            pin_end=pin_end,
            roundtrip=roundtrip,
            preserve_order=preserve_order,
        )

        if self._redis_client is not None:
            cached = await self._redis_client.get_json(cache_key, request_id=request_id)
            if isinstance(cached, dict):
                try:
                    cached_result = RoutePlanResult.model_validate(cached)
                    if cached_result.routing_mode == "osrm":
                        if self._metrics is not None:
                            self._metrics.record_route_cache_hit()
                        return cached_result, True
                except ValueError as exc:
                    logger.warning(
                        "route_cache_invalid_payload",
                        request_id=request_id,
                        key=cache_key,
                        error=str(exc),
                    )

        route_result: RoutePlanResult = await self._routing_service.plan_route(
            stops,
            pin_end=pin_end,
            roundtrip=roundtrip,
            preserve_order=preserve_order,
            request_id=request_id,
        )

        # Cache only verified OSRM routes so temporary OSRM outages do not stick in Redis.
        if self._redis_client is not None and route_result.routing_mode == "osrm":
            await self._redis_client.set_json(
                cache_key,
                route_result.model_dump(mode="json"),
                self._route_cache_ttl_seconds,
                request_id=request_id,
            )

        return route_result, False

    async def _resolve_prompt_intent(
        self,
        *,
        start_intent: ParsedStopIntent | None,
        middle_intents: Sequence[ParsedStopIntent],
        end_intent: ParsedStopIntent | None,
        current_location: CoordinateInput | None,
        request_id: str,
    ) -> tuple[list[ResolvedStopDraft], list[UnresolvedStopInfo]]:
        resolved: list[ResolvedStopDraft] = []
        unresolved: list[UnresolvedStopInfo] = []

        if start_intent is None:
            if current_location is not None:
                resolved.append(
                    ResolvedStopDraft(
                        id="stop-start",
                        label=current_location.label or "Current Location",
                        lat=current_location.lat,
                        lng=current_location.lng,
                        is_start=True,
                        is_end=False,
                        confidence=1.0,
                        source="user_gps",
                    )
                )
            else:
                unresolved.append(
                    UnresolvedStopInfo(
                        stop_id="stop-start",
                        original_query="Starting location",
                        reason="missing_start_location",
                        message=(
                            "No starting point was specified. "
                            "Use your current GPS location or select a starting pin on the map."
                        ),
                        is_start=True,
                        is_end=False,
                        candidates=[],
                    )
                )
        else:
            await self._resolve_single_intent(
                stop_id="stop-start",
                intent=start_intent,
                is_start=True,
                is_end=False,
                current_location=current_location,
                resolved_out=resolved,
                unresolved_out=unresolved,
                request_id=request_id,
            )

        for idx, mid_intent in enumerate(middle_intents, start=1):
            await self._resolve_single_intent(
                stop_id=f"stop-{idx}",
                intent=mid_intent,
                is_start=False,
                is_end=False,
                current_location=current_location,
                resolved_out=resolved,
                unresolved_out=unresolved,
                request_id=request_id,
            )

        if end_intent is not None:
            await self._resolve_single_intent(
                stop_id="stop-end",
                intent=end_intent,
                is_start=False,
                is_end=True,
                current_location=current_location,
                resolved_out=resolved,
                unresolved_out=unresolved,
                request_id=request_id,
            )

        return resolved, unresolved

    async def _resolve_single_intent(
        self,
        *,
        stop_id: str,
        intent: ParsedStopIntent,
        is_start: bool,
        is_end: bool,
        current_location: CoordinateInput | None,
        resolved_out: list[ResolvedStopDraft],
        unresolved_out: list[UnresolvedStopInfo],
        request_id: str,
    ) -> None:
        if intent.kind == "current_location":
            if current_location is not None:
                resolved_out.append(
                    ResolvedStopDraft(
                        id=stop_id,
                        label=current_location.label or intent.original_text or "Current Location",
                        lat=current_location.lat,
                        lng=current_location.lng,
                        is_start=is_start,
                        is_end=is_end,
                        confidence=1.0,
                        source="user_gps",
                    )
                )
            else:
                unresolved_out.append(
                    UnresolvedStopInfo(
                        stop_id=stop_id,
                        original_query=intent.original_text or "Current location",
                        reason="missing_current_location",
                        message=(
                            "Current GPS location is not available. "
                            "Enable device location or pick a starting pin on the map."
                        ),
                        is_start=is_start,
                        is_end=is_end,
                        candidates=[],
                    )
                )
            return

        if intent.kind == "direct_query":
            query_text = intent.query or ""
            await self._resolve_direct_query(
                stop_id=stop_id,
                query=query_text,
                display_fallback=intent.original_text or query_text,
                is_start=is_start,
                is_end=is_end,
                resolved_out=resolved_out,
                unresolved_out=unresolved_out,
                request_id=request_id,
            )
            return

        category_text = intent.category or ""
        landmark_text = intent.landmark_query or ""
        await self._resolve_nearby_category(
            stop_id=stop_id,
            category=category_text,
            landmark_query=landmark_text,
            radius_meters=intent.radius_meters,
            original_text=intent.original_text or f"{category_text} near {landmark_text}",
            is_start=is_start,
            is_end=is_end,
            resolved_out=resolved_out,
            unresolved_out=unresolved_out,
            request_id=request_id,
        )

    async def _resolve_explicit_stops(
        self,
        stops: Sequence[ExplicitStopInput],
        *,
        request_id: str,
    ) -> tuple[list[ResolvedStopDraft], list[UnresolvedStopInfo]]:
        resolved: list[ResolvedStopDraft] = []
        unresolved: list[UnresolvedStopInfo] = []

        for idx, stop in enumerate(stops):
            stop_id = stop.id or f"stop-{idx + 1}"
            if stop.lat is not None and stop.lng is not None:
                resolved.append(
                    ResolvedStopDraft(
                        id=stop_id,
                        label=stop.label or stop.address or f"Stop {idx + 1}",
                        lat=stop.lat,
                        lng=stop.lng,
                        is_start=stop.is_start,
                        is_end=stop.is_end,
                        confidence=stop.confidence if stop.confidence is not None else 1.0,
                        source=stop.source or "map_pin",
                        address=stop.address,
                    )
                )
            elif stop.query is not None:
                await self._resolve_direct_query(
                    stop_id=stop_id,
                    query=stop.query,
                    display_fallback=stop.label or stop.query,
                    is_start=stop.is_start,
                    is_end=stop.is_end,
                    resolved_out=resolved,
                    unresolved_out=unresolved,
                    request_id=request_id,
                )
            elif stop.category is not None and stop.landmark_query is not None:
                await self._resolve_nearby_category(
                    stop_id=stop_id,
                    category=stop.category,
                    landmark_query=stop.landmark_query,
                    radius_meters=stop.radius_meters,
                    original_text=stop.label or f"{stop.category} near {stop.landmark_query}",
                    is_start=stop.is_start,
                    is_end=stop.is_end,
                    resolved_out=resolved,
                    unresolved_out=unresolved,
                    request_id=request_id,
                )

        return resolved, unresolved

    async def _resolve_direct_query(
        self,
        *,
        stop_id: str,
        query: str,
        display_fallback: str,
        is_start: bool,
        is_end: bool,
        resolved_out: list[ResolvedStopDraft],
        unresolved_out: list[UnresolvedStopInfo],
        request_id: str,
    ) -> None:
        search_result = await self._geocoding_service.search_place(
            query,
            limit=5,
            request_id=request_id,
        )
        if self._metrics is not None:
            self._metrics.record_geocode_request(cache_hit=search_result.cache_hit)

        if search_result.resolved and search_result.best_match is not None:
            match = search_result.best_match
            resolved_out.append(
                ResolvedStopDraft(
                    id=stop_id,
                    label=match.name or display_fallback,
                    lat=match.lat,
                    lng=match.lng,
                    is_start=is_start,
                    is_end=is_end,
                    confidence=match.confidence,
                    source=match.source,
                    address=match.address,
                )
            )
            return

        unresolved_out.append(
            UnresolvedStopInfo(
                stop_id=stop_id,
                original_query=display_fallback,
                reason="not_found",
                message=f"Could not find a confident match for '{display_fallback}' in Ho Chi Minh City.",
                is_start=is_start,
                is_end=is_end,
                candidates=search_result.candidates,
            )
        )

    async def _resolve_nearby_category(
        self,
        *,
        stop_id: str,
        category: str,
        landmark_query: str,
        radius_meters: int,
        original_text: str,
        is_start: bool,
        is_end: bool,
        resolved_out: list[ResolvedStopDraft],
        unresolved_out: list[UnresolvedStopInfo],
        request_id: str,
    ) -> None:
        nearby_result = await self._geocoding_service.search_category_near_landmark(
            category,
            landmark_query,
            radius_meters=radius_meters,
            limit=5,
            request_id=request_id,
        )
        if self._metrics is not None:
            self._metrics.record_geocode_request(cache_hit=nearby_result.cache_hit)

        if nearby_result.resolved and nearby_result.best_match is not None:
            match = nearby_result.best_match
            resolved_out.append(
                ResolvedStopDraft(
                    id=stop_id,
                    label=match.name,
                    lat=match.lat,
                    lng=match.lng,
                    is_start=is_start,
                    is_end=is_end,
                    confidence=match.confidence,
                    source=match.source,
                    address=match.address,
                )
            )
            return

        if nearby_result.landmark is None:
            unresolved_out.append(
                UnresolvedStopInfo(
                    stop_id=stop_id,
                    original_query=original_text,
                    reason="not_found",
                    message=(
                        f"Could not locate reference landmark '{landmark_query}' in Ho Chi Minh City."
                    ),
                    is_start=is_start,
                    is_end=is_end,
                    candidates=nearby_result.candidates,
                )
            )
            return

        unresolved_out.append(
            UnresolvedStopInfo(
                stop_id=stop_id,
                original_query=original_text,
                reason="category_not_found",
                message=(
                    f"No matching '{nearby_result.category}' found within "
                    f"{nearby_result.radius_meters}m of '{nearby_result.landmark.name}'."
                ),
                is_start=is_start,
                is_end=is_end,
                candidates=nearby_result.candidates,
            )
        )
