"""Strict Pydantic v2 schemas for natural-language trip stop extraction.

Coordinate, distance, and duration fields are intentionally omitted and extra
fields are forbidden so the LLM layer cannot fabricate geospatial outputs.
"""

from typing import Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic_core import PydanticCustomError

MIN_TRIP_STOPS = 2
MAX_TRIP_STOPS = 15

StopIntentKind = Literal["current_location", "direct_query", "category_near_landmark"]
AddStopPosition = Literal["before_end", "before_stop", "after_stop"]


class ParsedStopIntent(BaseModel):
    """Text-level representation of a single extracted stop intent."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: StopIntentKind
    query: str | None = Field(
        default=None,
        description="Explicit address or landmark name for direct_query stops.",
    )
    category: str | None = Field(
        default=None,
        description="Normalized POI category for category_near_landmark stops.",
    )
    landmark_query: str | None = Field(
        default=None,
        description="Reference landmark text for category_near_landmark stops.",
    )
    radius_meters: int = Field(
        default=1000,
        ge=100,
        le=5000,
        description="Search radius around landmark_query in meters.",
    )
    original_text: str | None = Field(
        default=None,
        description="Original phrase from the user prompt for display and debugging.",
    )

    @field_validator("radius_meters", mode="before")
    @classmethod
    def default_null_radius(cls, value: Any) -> Any:
        return 1000 if value is None else value

    @model_validator(mode="after")
    def validate_kind_specific_fields(self) -> Self:
        if self.kind == "direct_query" and not self.query:
            raise ValueError("direct_query stop requires a non-empty query.")
        if self.kind == "category_near_landmark" and (
            not self.category or not self.landmark_query
        ):
            raise ValueError(
                "category_near_landmark stop requires non-empty category and landmark_query."
            )
        return self


class ParsedTripIntent(BaseModel):
    """Structured multi-stop trip intent extracted from free-form text.

    Stop count validation counts all explicitly extracted stops across ``start``,
    ``stops``, and ``end`` and enforces the business limit of 2 to 15 stops.
    When ``return_to_start`` is true, ``end`` must be omitted and at least one
    intermediate stop is required alongside ``start``.
    """

    model_config = ConfigDict(extra="forbid")

    start: ParsedStopIntent | None = None
    stops: list[ParsedStopIntent] = Field(default_factory=list)
    end: ParsedStopIntent | None = None
    return_to_start: bool = False

    @field_validator("stops", mode="before")
    @classmethod
    def default_null_stops(cls, value: Any) -> Any:
        return [] if value is None else value

    @field_validator("return_to_start", mode="before")
    @classmethod
    def default_null_return_to_start(cls, value: Any) -> Any:
        return False if value is None else value

    @property
    def total_stop_count(self) -> int:
        """Count explicit stop intents across start, intermediate stops, and end."""
        return (
            (1 if self.start is not None else 0)
            + len(self.stops)
            + (1 if self.end is not None else 0)
        )

    @model_validator(mode="after")
    def validate_trip_constraints(self) -> Self:
        if self.return_to_start and self.end is not None:
            raise ValueError("Cannot specify both an explicit end stop and return_to_start=True.")

        count = self.total_stop_count
        if count < MIN_TRIP_STOPS or count > MAX_TRIP_STOPS:
            raise PydanticCustomError(
                "stop_count_out_of_range",
                "Trip must contain between {min_stops} and {max_stops} stops; got {actual}.",
                {
                    "min_stops": MIN_TRIP_STOPS,
                    "max_stops": MAX_TRIP_STOPS,
                    "actual": count,
                },
            )
        return self


class LLMAttemptTrace(BaseModel):
    """Execution trace of a single provider attempt during stop extraction."""

    model_config = ConfigDict(extra="forbid")

    provider: str
    model: str
    attempt: int = Field(ge=0)
    outcome: str
    http_status: int | None = None
    raw_response_text: str | None = None
    error_detail: str | None = None
    latency_ms: float = Field(default=0.0, ge=0.0)


class LLMParseResult(BaseModel):
    """Successful LLM extraction outcome with safe execution metadata."""

    model_config = ConfigDict(extra="forbid")

    intent: ParsedTripIntent
    provider_name: str
    model: str
    latency_ms: float = Field(ge=0.0)
    raw_response: str | None = None
    attempts: list[LLMAttemptTrace] = Field(default_factory=list)


class ParsedAddStopIntent(BaseModel):
    """Structured coordinate-free intent for inserting one stop into an active route."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    intent: Literal["add_stop"] = "add_stop"
    stop: ParsedStopIntent
    position: AddStopPosition = "before_end"
    reference_stop_query: str | None = Field(
        default=None,
        description="Optional existing stop name referenced in relative placement.",
    )

    @field_validator("position", mode="before")
    @classmethod
    def default_null_position(cls, value: Any) -> Any:
        return "before_end" if value is None else value

    @field_validator("reference_stop_query", mode="before")
    @classmethod
    def normalize_blank_reference_stop_query(cls, value: Any) -> Any:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped if stripped else None
        return value

    @model_validator(mode="after")
    def validate_relative_position(self) -> Self:
        if self.position in ("before_stop", "after_stop") and not self.reference_stop_query:
            raise ValueError(
                "Relative position 'before_stop' or 'after_stop' requires a non-empty "
                "'reference_stop_query'."
            )
        if self.position == "before_end":
            self.reference_stop_query = None
        return self


class LLMAddStopParseResult(BaseModel):
    """Successful LLM extraction outcome for adding a stop to an active route."""

    model_config = ConfigDict(extra="forbid")

    intent: ParsedAddStopIntent
    provider_name: str
    model: str
    latency_ms: float = Field(ge=0.0)
    raw_response: str | None = None
    attempts: list[LLMAttemptTrace] = Field(default_factory=list)
