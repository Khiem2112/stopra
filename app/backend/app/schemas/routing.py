"""Typed Pydantic v2 contracts for multi-stop routing and GeoJSON geometry."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

RoutingMode = Literal["osrm", "fallback_haversine"]


class RoutableStop(BaseModel):
    """Input stop with verified WGS84 coordinates ready for routing."""

    id: str = Field(..., min_length=1)
    label: str = Field(..., min_length=1)
    lat: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    is_start: bool = False
    is_end: bool = False
    confidence: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    source: str | None = None
    address: str | None = None


class OrderedStop(BaseModel):
    """Stop positioned in the final optimized trip sequence (1-based order_index)."""

    id: str = Field(..., min_length=1)
    label: str = Field(..., min_length=1)
    lat: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    order_index: int = Field(..., ge=1)
    is_start: bool = False
    is_end: bool = False
    confidence: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    source: str | None = None
    address: str | None = None


class GeoJSONLineString(BaseModel):
    """GeoJSON LineString geometry storing coordinates in [longitude, latitude] order."""

    type: Literal["LineString"] = "LineString"
    coordinates: list[list[float]] = Field(..., min_length=2)

    @field_validator("coordinates")
    @classmethod
    def validate_wgs84_lon_lat_pairs(cls, value: list[list[float]]) -> list[list[float]]:
        for pair in value:
            if len(pair) != 2:
                raise ValueError("Each GeoJSON coordinate must be a [lng, lat] pair.")
            lng, lat = pair
            if not (-180.0 <= lng <= 180.0):
                raise ValueError(f"Longitude out of WGS84 bounds: {lng}")
            if not (-90.0 <= lat <= 90.0):
                raise ValueError(f"Latitude out of WGS84 bounds: {lat}")
        return value


class RouteLeg(BaseModel):
    """Single leg metrics between two consecutive ordered stops."""

    from_stop_id: str = Field(..., min_length=1)
    to_stop_id: str = Field(..., min_length=1)
    distance_meters: float = Field(..., ge=0.0, allow_inf_nan=False)
    duration_seconds: float = Field(..., ge=0.0, allow_inf_nan=False)


class RoutePlanResult(BaseModel):
    """Complete multi-stop routing output returned by RoutingService."""

    ordered_stops: list[OrderedStop] = Field(..., min_length=2)
    total_distance_meters: float = Field(..., ge=0.0, allow_inf_nan=False)
    total_duration_seconds: float = Field(..., ge=0.0, allow_inf_nan=False)
    geometry: GeoJSONLineString
    legs: list[RouteLeg] = Field(..., min_length=1)
    routing_mode: RoutingMode
    warning: str | None = None
