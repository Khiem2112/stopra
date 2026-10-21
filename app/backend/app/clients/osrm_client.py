"""Async HTTP client for self-hosted OSRM /route and /trip endpoints."""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import httpx

from app.core.config import settings
from app.schemas.routing import GeoJSONLineString, RoutableStop

DEFAULT_HEALTH_PROBE_COORDS = "106.698,10.7725;106.7,10.774"


class OSRMClientError(Exception):
    """Raised when OSRM is unreachable, times out, or returns an invalid payload."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        osrm_code: str | None = None,
        is_timeout: bool = False,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.osrm_code = osrm_code
        self.is_timeout = is_timeout


@dataclass(frozen=True)
class OSRMLegMetrics:
    """Distance and duration reported by OSRM for a single route leg."""

    distance_meters: float
    duration_seconds: float


@dataclass(frozen=True)
class OSRMRouteResponse:
    """Parsed OSRM /route response payload."""

    distance_meters: float
    duration_seconds: float
    geometry: GeoJSONLineString
    legs: list[OSRMLegMetrics]


@dataclass(frozen=True)
class OSRMTripResponse:
    """Parsed OSRM /trip response payload including input-to-trip ordering."""

    ordered_input_indices: list[int]
    distance_meters: float
    duration_seconds: float
    geometry: GeoJSONLineString
    legs: list[OSRMLegMetrics]


def _format_coord_value(value: float) -> str:
    """Format a WGS84 float cleanly without scientific notation."""
    formatted = f"{value:.6f}".rstrip("0").rstrip(".")
    return "0" if formatted in ("", "-0") else formatted


def format_osrm_coordinates(stops: Sequence[RoutableStop]) -> str:
    """Encode stops as semicolon-separated 'lng,lat' pairs required by OSRM."""
    return ";".join(
        f"{_format_coord_value(stop.lng)},{_format_coord_value(stop.lat)}" for stop in stops
    )


def _parse_geometry(raw_geometry: Any) -> GeoJSONLineString:
    if not isinstance(raw_geometry, dict):
        raise OSRMClientError("OSRM response is missing GeoJSON geometry.")
    try:
        return GeoJSONLineString.model_validate(raw_geometry)
    except Exception as exc:
        raise OSRMClientError(f"OSRM returned invalid GeoJSON geometry: {exc}") from exc


def _validate_non_negative_number(value: Any, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise OSRMClientError(f"OSRM response is missing numeric {field_name}.")
    numeric = float(value)
    if not math.isfinite(numeric) or numeric < 0.0:
        raise OSRMClientError(f"OSRM returned invalid {field_name}: {value!r}.")
    return numeric


def _parse_legs(raw_legs: Any, expected_count: int) -> list[OSRMLegMetrics]:
    if not isinstance(raw_legs, list) or len(raw_legs) != expected_count:
        raise OSRMClientError(
            f"OSRM returned unexpected leg count (expected {expected_count})."
        )
    parsed: list[OSRMLegMetrics] = []
    for raw_leg in raw_legs:
        if not isinstance(raw_leg, dict):
            raise OSRMClientError("OSRM leg entry is not an object.")
        distance = _validate_non_negative_number(raw_leg.get("distance"), "leg distance")
        duration = _validate_non_negative_number(raw_leg.get("duration"), "leg duration")
        parsed.append(OSRMLegMetrics(distance_meters=distance, duration_seconds=duration))
    return parsed


def _parse_trip_order(raw_waypoints: Any, expected_count: int) -> list[int]:
    """Reconstruct trip order from OSRM waypoints listed in original input order."""
    if not isinstance(raw_waypoints, list) or len(raw_waypoints) != expected_count:
        raise OSRMClientError(
            f"OSRM trip response returned unexpected waypoint count (expected {expected_count})."
        )

    order_slots: list[int | None] = [None] * expected_count
    for input_idx, waypoint in enumerate(raw_waypoints):
        if not isinstance(waypoint, dict):
            raise OSRMClientError("OSRM trip waypoint entry is not an object.")
        trips_index = waypoint.get("trips_index")
        waypoint_index = waypoint.get("waypoint_index")
        if trips_index != 0:
            raise OSRMClientError("OSRM trip could not connect all stops into a single trip.")
        if (
            isinstance(waypoint_index, bool)
            or not isinstance(waypoint_index, int)
            or not (0 <= waypoint_index < expected_count)
        ):
            raise OSRMClientError(f"OSRM trip returned invalid waypoint_index: {waypoint_index}")
        if order_slots[waypoint_index] is not None:
            raise OSRMClientError("OSRM trip returned duplicate waypoint_index values.")
        order_slots[waypoint_index] = input_idx

    return [idx for idx in order_slots if idx is not None]


class OSRMClient:
    """Resilient async client for OSRM routing and TSP trip optimization."""

    def __init__(
        self,
        base_url: str | None = None,
        timeout_seconds: float | None = None,
        profile: str = "driving",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._base_url = (base_url or settings.osrm_base_url).rstrip("/")
        self._timeout_seconds = (
            timeout_seconds if timeout_seconds is not None else settings.osrm_timeout_seconds
        )
        self._profile = profile
        self._http_client = http_client

    async def _request_json(
        self,
        path: str,
        params: dict[str, str],
        *,
        timeout_seconds: float | None = None,
    ) -> dict[str, Any]:
        url = f"{self._base_url}{path}"
        effective_timeout = (
            timeout_seconds if timeout_seconds is not None else self._timeout_seconds
        )

        try:
            if self._http_client is not None:
                response = await self._http_client.get(
                    url,
                    params=params,
                    timeout=effective_timeout,
                )
            else:
                async with httpx.AsyncClient(timeout=effective_timeout) as client:
                    response = await client.get(url, params=params)
        except httpx.TimeoutException as exc:
            raise OSRMClientError("OSRM request timed out.", is_timeout=True) from exc
        except httpx.HTTPError as exc:
            raise OSRMClientError(f"OSRM HTTP transport error: {exc}") from exc

        if response.status_code != 200:
            raise OSRMClientError(
                f"OSRM returned HTTP {response.status_code}.",
                status_code=response.status_code,
            )

        try:
            payload = response.json()
        except ValueError as exc:
            raise OSRMClientError("OSRM returned invalid JSON payload.") from exc

        if not isinstance(payload, dict):
            raise OSRMClientError("OSRM response payload is not a JSON object.")

        osrm_code = payload.get("code")
        if osrm_code != "Ok":
            message = payload.get("message") or f"OSRM returned status code {osrm_code!r}."
            raise OSRMClientError(
                str(message),
                status_code=response.status_code,
                osrm_code=str(osrm_code) if osrm_code is not None else None,
            )
        return payload

    async def route(self, stops: Sequence[RoutableStop]) -> OSRMRouteResponse:
        """Compute road polyline and metrics for stops in their exact given sequence."""
        if len(stops) < 2:
            raise ValueError("OSRM /route requires at least 2 stops.")

        coords = format_osrm_coordinates(stops)
        payload = await self._request_json(
            f"/route/v1/{self._profile}/{coords}",
            params={
                "overview": "full",
                "geometries": "geojson",
                "steps": "false",
            },
        )

        routes = payload.get("routes")
        if not isinstance(routes, list) or not routes or not isinstance(routes[0], dict):
            raise OSRMClientError("OSRM /route response did not contain a route.")

        primary_route = routes[0]
        distance = _validate_non_negative_number(primary_route.get("distance"), "route distance")
        duration = _validate_non_negative_number(primary_route.get("duration"), "route duration")

        geometry = _parse_geometry(primary_route.get("geometry"))
        legs = _parse_legs(primary_route.get("legs"), expected_count=len(stops) - 1)
        return OSRMRouteResponse(
            distance_meters=distance,
            duration_seconds=duration,
            geometry=geometry,
            legs=legs,
        )

    async def trip(
        self,
        stops: Sequence[RoutableStop],
        *,
        roundtrip: bool = False,
        fix_destination: bool = False,
    ) -> OSRMTripResponse:
        """Optimize multi-stop order via OSRM /trip with fixed start and optional fixed end."""
        if len(stops) < 2:
            raise ValueError("OSRM /trip requires at least 2 stops.")

        coords = format_osrm_coordinates(stops)
        params: dict[str, str] = {
            "source": "first",
            "roundtrip": "true" if roundtrip else "false",
            "overview": "full",
            "geometries": "geojson",
            "steps": "false",
        }
        if not roundtrip:
            params["destination"] = "last" if fix_destination else "any"

        payload = await self._request_json(
            f"/trip/v1/{self._profile}/{coords}",
            params=params,
        )

        trips = payload.get("trips")
        if not isinstance(trips, list) or len(trips) != 1 or not isinstance(trips[0], dict):
            raise OSRMClientError("OSRM /trip response did not contain a single connected trip.")

        primary_trip = trips[0]
        distance = _validate_non_negative_number(primary_trip.get("distance"), "trip distance")
        duration = _validate_non_negative_number(primary_trip.get("duration"), "trip duration")

        ordered_indices = _parse_trip_order(payload.get("waypoints"), expected_count=len(stops))
        if ordered_indices[0] != 0:
            raise OSRMClientError("OSRM /trip did not preserve the fixed starting stop.")
        if fix_destination and not roundtrip and ordered_indices[-1] != len(stops) - 1:
            raise OSRMClientError("OSRM /trip did not preserve the fixed final destination.")

        expected_legs = len(stops) if roundtrip else len(stops) - 1
        geometry = _parse_geometry(primary_trip.get("geometry"))
        legs = _parse_legs(primary_trip.get("legs"), expected_count=expected_legs)
        return OSRMTripResponse(
            ordered_input_indices=ordered_indices,
            distance_meters=distance,
            duration_seconds=duration,
            geometry=geometry,
            legs=legs,
        )

    async def check_health(self, timeout_seconds: float | None = None) -> bool:
        """Probe OSRM availability with a minimal HCMC route query without raising."""
        probe_timeout = (
            timeout_seconds
            if timeout_seconds is not None
            else min(self._timeout_seconds, 1.5)
        )
        try:
            await self._request_json(
                f"/route/v1/{self._profile}/{DEFAULT_HEALTH_PROBE_COORDS}",
                params={"overview": "false", "steps": "false"},
                timeout_seconds=probe_timeout,
            )
            return True
        except OSRMClientError:
            return False
