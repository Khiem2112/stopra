"""Typed Pydantic v2 contracts for PostGIS geocoding and nearby-category lookups."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

PlaceSource = Literal[
    "postgis_direct",
    "postgis_street_fallback",
    "postgis_category_nearby",
]


class PlaceCandidate(BaseModel):
    """Single geocoded Ho Chi Minh City candidate with WGS84 coordinates and confidence."""

    model_config = ConfigDict(extra="forbid")

    id: int | None = None
    name: str = Field(..., min_length=1)
    category: str | None = None
    address: str | None = None
    lat: float = Field(..., ge=-90.0, le=90.0, allow_inf_nan=False)
    lng: float = Field(..., ge=-180.0, le=180.0, allow_inf_nan=False)
    confidence: float = Field(..., ge=0.0, le=1.0, allow_inf_nan=False)
    tag_match: bool = False
    distance_meters: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    source: PlaceSource


class GeocodeSearchResult(BaseModel):
    """Result envelope for direct place, landmark, or street address geocoding."""

    model_config = ConfigDict(extra="forbid")

    query: str
    normalized_query: str
    candidates: list[PlaceCandidate] = Field(default_factory=list)
    resolved: bool
    best_match: PlaceCandidate | None = None
    cache_hit: bool = False
    needs_disambiguation: bool = False


class CategoryNearbyResult(BaseModel):
    """Result envelope for 'category near landmark' spatial lookups."""

    model_config = ConfigDict(extra="forbid")

    category: str
    landmark_query: str
    landmark: PlaceCandidate | None = None
    candidates: list[PlaceCandidate] = Field(default_factory=list)
    resolved: bool
    best_match: PlaceCandidate | None = None
    radius_meters: int = Field(..., ge=1)
    cache_hit: bool = False
