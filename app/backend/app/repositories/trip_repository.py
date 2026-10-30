"""Async PostgreSQL repository for persisting and retrieving planned trips."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.routing import GeoJSONLineString, OrderedStop, RoutingMode

_INSERT_TRIP_SQL = text(
    """
    INSERT INTO trips (
        id,
        raw_prompt,
        routing_mode,
        total_distance_meters,
        total_duration_seconds,
        stops_payload,
        route_geojson
    )
    VALUES (
        CAST(:id AS uuid),
        :raw_prompt,
        :routing_mode,
        :total_distance_meters,
        :total_duration_seconds,
        CAST(:stops_payload AS jsonb),
        CAST(:route_geojson AS jsonb)
    )
    RETURNING
        id,
        raw_prompt,
        routing_mode,
        total_distance_meters,
        total_duration_seconds,
        stops_payload,
        route_geojson,
        created_at
    """
)

_GET_TRIP_BY_ID_SQL = text(
    """
    SELECT
        id,
        raw_prompt,
        routing_mode,
        total_distance_meters,
        total_duration_seconds,
        stops_payload,
        route_geojson,
        created_at
    FROM trips
    WHERE id = CAST(:id AS uuid)
    """
)


@dataclass(frozen=True)
class PersistedTripRecord:
    """Typed representation of a row stored in the PostgreSQL trips table."""

    id: UUID
    raw_prompt: str | None
    routing_mode: RoutingMode
    total_distance_meters: float
    total_duration_seconds: float
    stops: list[OrderedStop]
    geometry: GeoJSONLineString
    created_at: datetime


def _decode_json_field(raw_value: Any) -> Any:
    if isinstance(raw_value, str):
        return json.loads(raw_value)
    return raw_value


def _row_to_record(row: Any) -> PersistedTripRecord:
    raw_stops = _decode_json_field(row["stops_payload"])
    raw_geometry = _decode_json_field(row["route_geojson"])
    stops = [OrderedStop.model_validate(item) for item in raw_stops]
    geometry = GeoJSONLineString.model_validate(raw_geometry)
    raw_id = row["id"]
    trip_uuid = raw_id if isinstance(raw_id, UUID) else UUID(str(raw_id))

    return PersistedTripRecord(
        id=trip_uuid,
        raw_prompt=row["raw_prompt"],
        routing_mode=row["routing_mode"],
        total_distance_meters=float(row["total_distance_meters"]),
        total_duration_seconds=float(row["total_duration_seconds"]),
        stops=stops,
        geometry=geometry,
        created_at=row["created_at"],
    )


class TripRepository:
    """Async repository handling parameterized SQL reads and writes on trips."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def assign_owner(self, trip_id: UUID, owner_id: UUID) -> None:
        await self._session.execute(text(
            "UPDATE trips SET owner_id=:owner WHERE id=:id AND owner_id IS NULL"
        ), {"id": trip_id, "owner": owner_id})
        await self._session.commit()

    async def get_owned_trip(self, trip_id: UUID, owner_id: UUID) -> PersistedTripRecord | None:
        row = (await self._session.execute(text(
            "SELECT * FROM trips WHERE id=:id AND owner_id=:owner"
        ), {"id": trip_id, "owner": owner_id})).mappings().one_or_none()
        return _row_to_record(row) if row is not None else None

    async def create_trip(
        self,
        *,
        raw_prompt: str | None,
        routing_mode: RoutingMode,
        total_distance_meters: float,
        total_duration_seconds: float,
        stops: list[OrderedStop],
        geometry: GeoJSONLineString,
        trip_id: UUID | None = None,
    ) -> PersistedTripRecord:
        """Persist a planned trip in its own short committed transaction."""
        assigned_id = trip_id or uuid.uuid4()
        stops_json = json.dumps([stop.model_dump(mode="json") for stop in stops], ensure_ascii=False)
        geometry_json = json.dumps(geometry.model_dump(mode="json"), ensure_ascii=False)

        row = (
            await self._session.execute(
                _INSERT_TRIP_SQL,
                {
                    "id": str(assigned_id),
                    "raw_prompt": raw_prompt,
                    "routing_mode": routing_mode,
                    "total_distance_meters": float(total_distance_meters),
                    "total_duration_seconds": float(total_duration_seconds),
                    "stops_payload": stops_json,
                    "route_geojson": geometry_json,
                },
            )
        ).mappings().one()
        await self._session.commit()
        return _row_to_record(row)

    async def get_trip_by_id(self, trip_id: UUID) -> PersistedTripRecord | None:
        """Fetch a persisted trip by UUID, returning None when absent."""
        row = (
            await self._session.execute(
                _GET_TRIP_BY_ID_SQL,
                {"id": str(trip_id)},
            )
        ).mappings().one_or_none()
        if row is None:
            return None
        return _row_to_record(row)
