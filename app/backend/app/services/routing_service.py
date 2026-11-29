"""Multi-stop routing service with OSRM optimization and Haversine fallback."""

import math
from collections.abc import Sequence

import structlog

from app.clients.osrm_client import OSRMClient, OSRMClientError, OSRMLegMetrics
from app.schemas.routing import (
    GeoJSONLineString,
    OrderedStop,
    RoutableStop,
    RouteLeg,
    RoutePlanResult,
)

MIN_STOPS = 2
MAX_STOPS = 15
EARTH_RADIUS_METERS = 6_371_000.0
FALLBACK_URBAN_SPEED_KMH = 25.0
FALLBACK_URBAN_SPEED_MPS = (FALLBACK_URBAN_SPEED_KMH * 1000.0) / 3600.0
FALLBACK_WARNING_MESSAGE = (
    "Hệ thống chỉ đường tạm thời gián đoạn. "
    "Thứ tự, khoảng cách và thời gian dưới đây chỉ là ước tính theo đường thẳng."
)

logger = structlog.get_logger(__name__)


class RoutingValidationError(ValueError):
    """Raised when input stops violate Stopra trip constraints."""


def haversine_distance_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Compute great-circle distance in meters between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lng2 - lng1)

    sin_half_lat = math.sin(delta_phi / 2.0)
    sin_half_lng = math.sin(delta_lambda / 2.0)
    a = sin_half_lat**2 + math.cos(phi1) * math.cos(phi2) * (sin_half_lng**2)
    central_angle = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_METERS * central_angle


def _prepare_stops(
    stops: Sequence[RoutableStop],
    *,
    pin_end: bool,
    roundtrip: bool,
) -> tuple[list[RoutableStop], bool, bool]:
    """Validate stop counts and normalize start/end positions for OSRM and fallback."""
    stop_list = list(stops)
    if len(stop_list) < MIN_STOPS or len(stop_list) > MAX_STOPS:
        raise RoutingValidationError(
            f"A trip must contain between {MIN_STOPS} and {MAX_STOPS} stops "
            f"(received {len(stop_list)})."
        )

    explicit_starts = [idx for idx, stop in enumerate(stop_list) if stop.is_start]
    if len(explicit_starts) > 1:
        raise RoutingValidationError("At most one stop can be marked as the starting point.")
    start_idx = explicit_starts[0] if explicit_starts else 0
    start_stop = stop_list[start_idx]

    explicit_ends = [idx for idx, stop in enumerate(stop_list) if stop.is_end]
    if len(explicit_ends) > 1:
        raise RoutingValidationError("At most one stop can be marked as the final destination.")

    effective_roundtrip = roundtrip
    pinned_end_idx: int | None = explicit_ends[0] if explicit_ends else None

    if pinned_end_idx is not None and pinned_end_idx == start_idx:
        effective_roundtrip = True
        pinned_end_idx = None

    if (
        effective_roundtrip
        and pinned_end_idx is not None
        and stop_list[pinned_end_idx].id != start_stop.id
    ):
        raise RoutingValidationError(
            "Cannot combine roundtrip mode with a different pinned final destination."
        )

    if not effective_roundtrip and pinned_end_idx is None and pin_end:
        pinned_end_idx = len(stop_list) - 1 if len(stop_list) - 1 != start_idx else None

    # Collapse a trailing duplicate of the start stop into explicit roundtrip routing.
    if (
        pinned_end_idx is not None
        and pinned_end_idx != start_idx
        and stop_list[pinned_end_idx].id == start_stop.id
    ):
        effective_roundtrip = True
        stop_list = [stop for idx, stop in enumerate(stop_list) if idx != pinned_end_idx]
        if pinned_end_idx < start_idx:
            start_idx -= 1
        pinned_end_idx = None
    elif (
        effective_roundtrip
        and len(stop_list) >= 2
        and stop_list[-1].id == start_stop.id
        and (len(stop_list) - 1) != start_idx
    ):
        stop_list = stop_list[:-1]

    if len(stop_list) < MIN_STOPS:
        raise RoutingValidationError(
            "A trip requires at least 2 distinct stops after normalizing start and end."
        )

    ordered: list[RoutableStop] = [stop_list[start_idx]]
    pinned_end_stop: RoutableStop | None = None
    for idx, stop in enumerate(stop_list):
        if idx == start_idx:
            continue
        if pinned_end_idx is not None and idx == pinned_end_idx:
            pinned_end_stop = stop
            continue
        ordered.append(stop)

    has_pinned_end = pinned_end_stop is not None and not effective_roundtrip
    if pinned_end_stop is not None and has_pinned_end:
        ordered.append(pinned_end_stop)

    return ordered, has_pinned_end, effective_roundtrip


def _build_ordered_stops(stops: Sequence[RoutableStop]) -> list[OrderedStop]:
    total = len(stops)
    return [
        OrderedStop(
            id=stop.id,
            label=stop.label,
            lat=stop.lat,
            lng=stop.lng,
            order_index=idx + 1,
            is_start=(idx == 0),
            is_end=(idx == total - 1),
            confidence=stop.confidence,
            source=stop.source,
            address=stop.address,
        )
        for idx, stop in enumerate(stops)
    ]


def _build_legs_from_osrm(
    ordered_stops: Sequence[OrderedStop],
    osrm_legs: Sequence[OSRMLegMetrics],
) -> list[RouteLeg]:
    return [
        RouteLeg(
            from_stop_id=ordered_stops[idx].id,
            to_stop_id=ordered_stops[idx + 1].id,
            distance_meters=round(leg.distance_meters, 2),
            duration_seconds=round(leg.duration_seconds, 2),
        )
        for idx, leg in enumerate(osrm_legs)
    ]


def _order_nearest_neighbor(
    prepared_stops: Sequence[RoutableStop],
    *,
    has_pinned_end: bool,
    effective_roundtrip: bool,
    preserve_order: bool,
) -> list[RoutableStop]:
    """Deterministically order stops by Haversine nearest neighbor from Stop 1."""
    if preserve_order or len(prepared_stops) == 2:
        sequence = list(prepared_stops)
        if effective_roundtrip:
            sequence.append(prepared_stops[0])
        return sequence

    start_stop = prepared_stops[0]
    if has_pinned_end:
        candidates = list(enumerate(prepared_stops[1:-1], start=1))
        end_stop: RoutableStop | None = prepared_stops[-1]
    else:
        candidates = list(enumerate(prepared_stops[1:], start=1))
        end_stop = None

    ordered: list[RoutableStop] = [start_stop]
    current = start_stop
    remaining = candidates

    while remaining:
        # Tie-break equal Haversine distances by original input index for determinism.
        best_pos = min(
            range(len(remaining)),
            key=lambda pos: (
                haversine_distance_meters(
                    current.lat,
                    current.lng,
                    remaining[pos][1].lat,
                    remaining[pos][1].lng,
                ),
                remaining[pos][0],
            ),
        )
        _, next_stop = remaining.pop(best_pos)
        ordered.append(next_stop)
        current = next_stop

    if end_stop is not None:
        ordered.append(end_stop)
    elif effective_roundtrip:
        ordered.append(start_stop)

    return ordered


def _build_haversine_fallback_result(
    prepared_stops: Sequence[RoutableStop],
    *,
    has_pinned_end: bool,
    effective_roundtrip: bool,
    preserve_order: bool,
) -> RoutePlanResult:
    ordered_raw = _order_nearest_neighbor(
        prepared_stops,
        has_pinned_end=has_pinned_end,
        effective_roundtrip=effective_roundtrip,
        preserve_order=preserve_order,
    )
    ordered_stops = _build_ordered_stops(ordered_raw)

    legs: list[RouteLeg] = []
    for idx in range(len(ordered_stops) - 1):
        origin = ordered_stops[idx]
        dest = ordered_stops[idx + 1]
        distance_meters = round(
            haversine_distance_meters(origin.lat, origin.lng, dest.lat, dest.lng),
            2,
        )
        duration_seconds = round(distance_meters / FALLBACK_URBAN_SPEED_MPS, 2)
        legs.append(
            RouteLeg(
                from_stop_id=origin.id,
                to_stop_id=dest.id,
                distance_meters=distance_meters,
                duration_seconds=duration_seconds,
            )
        )

    total_distance = round(sum(leg.distance_meters for leg in legs), 2)
    total_duration = round(sum(leg.duration_seconds for leg in legs), 2)
    # GeoJSON LineString strictly expects [longitude, latitude] coordinate pairs.
    geometry = GeoJSONLineString(
        type="LineString",
        coordinates=[[stop.lng, stop.lat] for stop in ordered_stops],
    )

    return RoutePlanResult(
        ordered_stops=ordered_stops,
        total_distance_meters=total_distance,
        total_duration_seconds=total_duration,
        geometry=geometry,
        legs=legs,
        routing_mode="fallback_haversine",
        warning=FALLBACK_WARNING_MESSAGE,
    )


class RoutingService:
    """Domain service coordinating OSRM road routing and Haversine fallback."""

    def __init__(self, osrm_client: OSRMClient | None = None) -> None:
        self._osrm_client = osrm_client or OSRMClient()

    async def plan_route(
        self,
        stops: Sequence[RoutableStop],
        *,
        pin_end: bool = False,
        roundtrip: bool = False,
        preserve_order: bool = False,
        request_id: str | None = None,
        reject_unreachable: bool = False,
    ) -> RoutePlanResult:
        """Compute optimal stop order, geometry, and ETA via OSRM with automatic fallback."""
        prepared_stops, has_pinned_end, effective_roundtrip = _prepare_stops(
            stops,
            pin_end=pin_end,
            roundtrip=roundtrip,
        )

        try:
            if preserve_order:
                route_sequence = (
                    [*prepared_stops, prepared_stops[0]]
                    if effective_roundtrip
                    else list(prepared_stops)
                )
                route_response = await self._osrm_client.route(route_sequence)
                ordered_stops = _build_ordered_stops(route_sequence)
                legs = _build_legs_from_osrm(ordered_stops, route_response.legs)
                return RoutePlanResult(
                    ordered_stops=ordered_stops,
                    total_distance_meters=round(route_response.distance_meters, 2),
                    total_duration_seconds=round(route_response.duration_seconds, 2),
                    geometry=route_response.geometry,
                    legs=legs,
                    routing_mode="osrm",
                    warning=None,
                )

            if len(prepared_stops) == 2 and not effective_roundtrip:
                route_response = await self._osrm_client.route(prepared_stops)
                ordered_stops = _build_ordered_stops(prepared_stops)
                legs = _build_legs_from_osrm(ordered_stops, route_response.legs)
                return RoutePlanResult(
                    ordered_stops=ordered_stops,
                    total_distance_meters=round(route_response.distance_meters, 2),
                    total_duration_seconds=round(route_response.duration_seconds, 2),
                    geometry=route_response.geometry,
                    legs=legs,
                    routing_mode="osrm",
                    warning=None,
                )

            trip_response = await self._osrm_client.trip(
                prepared_stops,
                roundtrip=effective_roundtrip,
                fix_destination=has_pinned_end,
            )
            ordered_raw = [prepared_stops[idx] for idx in trip_response.ordered_input_indices]
            if effective_roundtrip:
                ordered_raw.append(prepared_stops[0])
            ordered_stops = _build_ordered_stops(ordered_raw)
            legs = _build_legs_from_osrm(ordered_stops, trip_response.legs)
            return RoutePlanResult(
                ordered_stops=ordered_stops,
                total_distance_meters=round(trip_response.distance_meters, 2),
                total_duration_seconds=round(trip_response.duration_seconds, 2),
                geometry=trip_response.geometry,
                legs=legs,
                routing_mode="osrm",
                warning=None,
            )
        except OSRMClientError as exc:
            if reject_unreachable and exc.osrm_code in {"NoRoute", "NoTrip", "NoSegment"}:
                raise RoutingValidationError("Không tìm thấy đường đi tới điểm đã chọn.") from exc
            logger.warning(
                "osrm_routing_fallback",
                request_id=request_id,
                reason=str(exc),
                status_code=exc.status_code,
                osrm_code=exc.osrm_code,
                is_timeout=exc.is_timeout,
                stop_count=len(prepared_stops),
            )
            return _build_haversine_fallback_result(
                prepared_stops,
                has_pinned_end=has_pinned_end,
                effective_roundtrip=effective_roundtrip,
                preserve_order=preserve_order,
            )
