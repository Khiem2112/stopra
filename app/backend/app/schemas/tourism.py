"""Verified tourism metadata and bounded day-planning contracts."""

from datetime import date, datetime
from typing import Annotated, Literal, Self
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator

from app.schemas.routing import RoutePlanResult

HCMC_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
PlaceId = Annotated[int, Field(gt=0, le=9_223_372_036_854_775_807)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class OpeningWindow(StrictModel):
    weekday: int = Field(ge=0, le=6)
    opens: int = Field(ge=0, lt=1440)
    closes: int = Field(gt=0, le=1440)

    @model_validator(mode="after")
    def validate_interval(self) -> Self:
        if self.closes <= self.opens:
            raise ValueError("Split overnight hours into separate local-day intervals.")
        return self


class PriceReference(StrictModel):
    minimum: int = Field(ge=0, le=1_000_000_000)
    maximum: int = Field(ge=0, le=1_000_000_000)
    unit: Literal["person", "group"]
    currency: Literal["VND"] = "VND"
    source_url: HttpUrl
    verified_on: date

    @model_validator(mode="after")
    def validate_range(self) -> Self:
        if self.maximum < self.minimum:
            raise ValueError("Price maximum must be at least the minimum.")
        return self


class TourismMetadata(StrictModel):
    activity: Literal["sightseeing", "food", "leisure"]
    interests: list[str] = Field(default_factory=list, max_length=10)
    visit_minutes: int = Field(ge=5, le=480)
    in_hcmc: bool
    source_url: HttpUrl
    verified_on: date
    opening_hours: list[OpeningWindow] = Field(default_factory=list, max_length=28)
    exceptions: dict[date, list[OpeningWindow]] = Field(default_factory=dict, max_length=60)
    price: PriceReference | None = None

    @model_validator(mode="after")
    def validate_tags_and_exceptions(self) -> Self:
        self.interests = sorted({tag.lower() for tag in self.interests if tag.strip()})
        if any(len(tag) > 40 for tag in self.interests):
            raise ValueError("Interest tags must be at most 40 characters.")
        for day, windows in self.exceptions.items():
            if len(windows) > 4 or any(window.weekday != day.weekday() for window in windows):
                raise ValueError("Exception windows must match their local date.")
        return self


class ContentDraft(StrictModel):
    expected_revision: int = Field(ge=0)
    metadata: TourismMetadata


class ContentAction(StrictModel):
    expected_revision: int = Field(ge=1)


class TourismPlace(StrictModel):
    id: int
    name: str
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(ge=-180, le=180, allow_inf_nan=False)
    address: str | None = None
    data_source: str
    provenance: list[dict[str, str | None]] = Field(default_factory=list)
    metadata: TourismMetadata


class DayPlanRequest(StrictModel):
    start_place_id: PlaceId
    end_place_id: PlaceId | None = None
    start_at: datetime
    available_minutes: int = Field(ge=30, le=960)
    people: int = Field(ge=1, le=50)
    budget_vnd: int = Field(ge=0, le=50_000_000_000)
    interests: list[str] = Field(default_factory=list, max_length=10)
    required_place_ids: list[PlaceId] = Field(default_factory=list, max_length=8)
    excluded_place_ids: list[PlaceId] = Field(default_factory=list, max_length=30)
    max_visits: int = Field(default=4, ge=1, le=8)
    travel_mode: Literal["driving"] = "driving"

    @model_validator(mode="after")
    def validate_constraints(self) -> Self:
        if self.start_at.tzinfo is None:
            raise ValueError("start_at must include a timezone offset.")
        self.start_at = self.start_at.astimezone(HCMC_TZ)
        if len(set(self.required_place_ids)) != len(self.required_place_ids):
            raise ValueError("Pinned places must be unique.")
        if len(self.required_place_ids) > self.max_visits:
            raise ValueError("Pinned places exceed max_visits.")
        if set(self.required_place_ids) & set(self.excluded_place_ids):
            raise ValueError("A place cannot be both pinned and excluded.")
        endpoints = {self.start_place_id, self.end_place_id}
        if endpoints & set(self.required_place_ids + self.excluded_place_ids):
            raise ValueError("Start/end cannot also be activity visits or excluded.")
        self.interests = sorted({tag.strip().lower() for tag in self.interests if tag.strip()})
        if any(len(tag) > 40 for tag in self.interests):
            raise ValueError("Interest tags must be at most 40 characters.")
        return self


class ScheduledVisit(StrictModel):
    place: TourismPlace
    arrival_at: datetime
    starts_at: datetime
    ends_at: datetime
    waiting_seconds: float
    price: PriceReference | None
    group_minimum_vnd: int | None
    group_maximum_vnd: int | None


class CostEstimate(StrictModel):
    known_minimum_vnd: int
    known_maximum_vnd: int
    missing_place_ids: list[int]
    complete: bool
    within_budget: bool | None
    people: int
    scope: str = "Vé, hoạt động và ăn uống được liệt kê; chưa gồm di chuyển và mua sắm."


class DayAlternative(StrictModel):
    id: str
    strategy: Literal["interests", "saving", "less_travel"]
    reasons: list[str]
    visits: list[ScheduledVisit]
    route: RoutePlanResult
    cost: CostEstimate
    ends_at: datetime
    elapsed_seconds: float
    waiting_seconds: float
    visit_seconds: float
    preference_matches: int
    estimated_schedule: bool


class DayPlanResponse(StrictModel):
    plan_id: UUID | None = None
    plan_token: str | None = None
    alternatives: list[DayAlternative]
    messages: list[str]
    incomplete_search: bool = False
    routing_calls: int = 0


class AccountCredentials(StrictModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=10, max_length=128)


class SaveTripRequest(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    plan_id: UUID
    plan_token: str = Field(min_length=32, max_length=128)
    alternative_id: str = Field(min_length=1, max_length=64)


class SavedTripUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    archived: bool | None = None


class ReplanRequest(StrictModel):
    start_at: datetime

    @model_validator(mode="after")
    def validate_timezone(self) -> Self:
        if self.start_at.tzinfo is None:
            raise ValueError("start_at must include a timezone offset.")
        return self
