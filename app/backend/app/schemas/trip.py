"""Typed Pydantic v2 contracts for multi-stop trip planning and persistence."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.geocoding import PlaceCandidate
from app.schemas.prompt_parser import MAX_TRIP_STOPS, MIN_TRIP_STOPS, AddStopPosition
from app.schemas.routing import (
    GeoJSONLineString,
    OrderedStop,
    RoutableStop,
    RouteLeg,
    RoutingMode,
)

TripPlanStatus = Literal["planned", "needs_disambiguation"]
AddStopStatus = Literal["planned", "needs_disambiguation", "needs_placement_clarification"]
PlacementClarificationReason = Literal[
    "reference_not_found",
    "reference_ambiguous",
    "reference_conflict_start",
    "reference_conflict_end",
]
UnresolvedReason = Literal[
    "not_found",
    "ambiguous",
    "missing_current_location",
    "missing_start_location",
    "category_not_found",
]


class CoordinateInput(BaseModel):
    """WGS84 coordinate pair supplied from device GPS or map selection."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    lat: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    label: str | None = Field(default=None, min_length=1)


class ExplicitStopInput(BaseModel):
    """Explicit stop supplied directly by coordinates, text query, or category-near-landmark."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str | None = Field(default=None, min_length=1)
    label: str | None = Field(default=None, min_length=1)
    lat: float | None = Field(default=None, ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float | None = Field(default=None, ge=-180.0, le=180.0, allow_inf_nan=False)
    query: str | None = Field(default=None, min_length=1)
    category: str | None = Field(default=None, min_length=1)
    landmark_query: str | None = Field(default=None, min_length=1)
    radius_meters: int = Field(default=1000, ge=100, le=5000)
    is_start: bool = False
    is_end: bool = False
    source: str | None = Field(default=None, min_length=1)
    address: str | None = Field(default=None, min_length=1)
    confidence: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_stop_definition(self) -> Self:
        has_lat = self.lat is not None
        has_lng = self.lng is not None
        if has_lat != has_lng:
            raise ValueError("Both 'lat' and 'lng' must be provided together.")

        has_coords = has_lat and has_lng
        has_query = bool(self.query)
        has_nearby = bool(self.category) and bool(self.landmark_query)

        if bool(self.category) != bool(self.landmark_query) and not has_coords and not has_query:
            raise ValueError(
                "Both 'category' and 'landmark_query' are required for nearby-category stops."
            )

        if not (has_coords or has_query or has_nearby):
            raise ValueError(
                "Each stop must specify coordinates (lat/lng), a text query, "
                "or category + landmark_query."
            )
        return self


class TripPlanRequest(BaseModel):
    """Input payload supporting either a natural-language prompt or an explicit stop array."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    prompt: str | None = None
    current_location: CoordinateInput | None = None
    stops: list[ExplicitStopInput] | None = None
    pin_end: bool | None = None
    return_to_start: bool = False
    preserve_order: bool = False

    @field_validator("prompt")
    @classmethod
    def normalize_blank_prompt(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped if stripped else None

    @model_validator(mode="after")
    def validate_request_mode(self) -> Self:
        has_prompt = self.prompt is not None
        has_stops = self.stops is not None

        if not has_prompt and not has_stops:
            raise ValueError("Provide either a non-empty 'prompt' or an explicit 'stops' list.")
        if has_prompt and has_stops:
            raise ValueError("Provide either 'prompt' or 'stops', not both in the same request.")

        if self.stops is not None:
            count = len(self.stops)
            if count < MIN_TRIP_STOPS or count > MAX_TRIP_STOPS:
                raise ValueError(
                    f"A trip must contain between {MIN_TRIP_STOPS} and {MAX_TRIP_STOPS} stops "
                    f"(received {count})."
                )
            start_count = sum(1 for stop in self.stops if stop.is_start)
            end_count = sum(1 for stop in self.stops if stop.is_end)
            if start_count > 1:
                raise ValueError("At most one stop can be marked with is_start=True.")
            if end_count > 1:
                raise ValueError("At most one stop can be marked with is_end=True.")
        return self


class ResolvedStopDraft(BaseModel):
    """Resolved stop returned prior to final routing when another stop needs disambiguation."""

    id: str = Field(..., min_length=1)
    label: str = Field(..., min_length=1)
    lat: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    is_start: bool = False
    is_end: bool = False
    confidence: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    source: str | None = None
    address: str | None = None


class UnresolvedStopInfo(BaseModel):
    """Actionable metadata for any stop that could not be safely resolved to coordinates."""

    stop_id: str = Field(..., min_length=1)
    original_query: str = Field(..., min_length=1)
    reason: UnresolvedReason
    message: str = Field(..., min_length=1)
    is_start: bool = False
    is_end: bool = False
    candidates: list[PlaceCandidate] = Field(default_factory=list)


class TripPlanResponse(BaseModel):
    """Unified trip planning response for planned routes and unresolved-stop recovery."""

    status: TripPlanStatus
    trip_id: UUID | None = None
    stops: list[OrderedStop] = Field(default_factory=list)
    resolved_stops: list[ResolvedStopDraft] = Field(default_factory=list)
    unresolved_stops: list[UnresolvedStopInfo] = Field(default_factory=list)
    total_distance_meters: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    total_duration_seconds: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    geometry: GeoJSONLineString | None = None
    legs: list[RouteLeg] = Field(default_factory=list)
    routing_mode: RoutingMode | None = None
    warning: str | None = None
    cache_hit: bool = False
    duration_ms: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    stage_timings_ms: dict[str, float] = Field(default_factory=dict)
    llm_provider: str | None = None
    request_id: str
    created_at: datetime | None = None


class TripDetailResponse(BaseModel):
    """Persisted trip representation returned by GET /api/v1/trips/{trip_id}."""

    trip_id: UUID
    raw_prompt: str | None = None
    routing_mode: RoutingMode
    total_distance_meters: float = Field(..., ge=0.0, allow_inf_nan=False)
    total_duration_seconds: float = Field(..., ge=0.0, allow_inf_nan=False)
    stops: list[OrderedStop]
    geometry: GeoJSONLineString
    created_at: datetime


class InsertionPositionOption(BaseModel):
    """Valid insertion slot offered when a relative placement phrase needs clarification."""

    insert_index: int = Field(..., ge=1)
    label: str = Field(..., min_length=1)


class PlacementClarificationInfo(BaseModel):
    """Actionable clarification metadata when a relative reference stop is ambiguous or conflicting."""

    reason: PlacementClarificationReason
    reference_query: str | None = None
    requested_position: AddStopPosition
    message: str = Field(..., min_length=1)
    matched_stop_ids: list[str] = Field(default_factory=list)
    options: list[InsertionPositionOption] = Field(default_factory=list)


class AddStopToRouteRequest(BaseModel):
    """Input payload for inserting one stop into an active route without mutating saved snapshots."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    current_stops: list[RoutableStop] = Field(
        ...,
        min_length=MIN_TRIP_STOPS,
        max_length=MAX_TRIP_STOPS,
    )
    prompt: str | None = None
    new_stop: ExplicitStopInput | None = None
    insert_index: int | None = Field(default=None, ge=1)
    current_location: CoordinateInput | None = None

    @field_validator("prompt")
    @classmethod
    def normalize_blank_prompt(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped if stripped else None

    @model_validator(mode="after")
    def validate_add_stop_request(self) -> Self:
        has_prompt = self.prompt is not None
        has_new_stop = self.new_stop is not None

        if not has_prompt and not has_new_stop:
            raise ValueError("Provide either a non-empty 'prompt' or an explicit 'new_stop'.")
        if has_prompt and has_new_stop:
            raise ValueError("Provide either 'prompt' or 'new_stop', not both in the same request.")

        if self.insert_index is not None and self.insert_index > len(self.current_stops) - 1:
            raise ValueError(
                f"'insert_index' must be between 1 and {len(self.current_stops) - 1} "
                "to preserve the start and end stops."
            )
        return self


class AddStopToRouteResponse(BaseModel):
    """Response for adding a stop to an active route, supporting clarification and fallback."""

    status: AddStopStatus
    stops: list[OrderedStop] = Field(default_factory=list)
    total_distance_meters: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    total_duration_seconds: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    geometry: GeoJSONLineString | None = None
    legs: list[RouteLeg] = Field(default_factory=list)
    routing_mode: RoutingMode | None = None
    warning: str | None = None
    cache_hit: bool = False
    duration_ms: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    stage_timings_ms: dict[str, float] = Field(default_factory=dict)
    llm_provider: str | None = None
    request_id: str
    inserted_index: int | None = Field(default=None, ge=1)
    added_stop_id: str | None = None
    resolved_new_stop: ResolvedStopDraft | None = None
    unresolved_stop: UnresolvedStopInfo | None = None
    placement_clarification: PlacementClarificationInfo | None = None
