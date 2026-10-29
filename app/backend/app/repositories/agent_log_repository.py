"""Async PostgreSQL repository for persisting, filtering, and reviewing agent audit logs."""

from __future__ import annotations

import json
import uuid
from collections.abc import Sequence
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.schemas.admin_logs import (
    AgentLogItem,
    AgentLogLLMStatus,
    AgentLogSummaryMetrics,
    AgentLogTripStatus,
    ReviewVerdict,
)
from app.schemas.prompt_parser import LLMAttemptTrace

logger = structlog.get_logger(__name__)

_ENSURE_AGENT_LOGS_DDL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS agent_logs (
        id UUID PRIMARY KEY,
        request_id VARCHAR(64) NOT NULL,
        trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
        raw_prompt TEXT NOT NULL,
        has_current_location BOOLEAN NOT NULL DEFAULT FALSE,
        llm_status VARCHAR(16) NOT NULL,
        llm_provider VARCHAR(64),
        llm_model VARCHAR(128),
        llm_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0.0,
        raw_llm_response TEXT,
        parsed_intent JSONB,
        attempts_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
        trip_status VARCHAR(32) NOT NULL,
        resolved_stops JSONB NOT NULL DEFAULT '[]'::jsonb,
        unresolved_stops JSONB NOT NULL DEFAULT '[]'::jsonb,
        error_code VARCHAR(64),
        error_message TEXT,
        review_verdict VARCHAR(16) NOT NULL DEFAULT 'unreviewed',
        review_note TEXT,
        reviewed_by VARCHAR(64),
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_agent_logs_created_at ON agent_logs (created_at DESC)",
    (
        "CREATE INDEX IF NOT EXISTS idx_agent_logs_review_verdict "
        "ON agent_logs (review_verdict, created_at DESC)"
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_agent_logs_trip_status "
        "ON agent_logs (trip_status, created_at DESC)"
    ),
    "CREATE INDEX IF NOT EXISTS idx_agent_logs_request_id ON agent_logs (request_id)",
)

_INSERT_AGENT_LOG_SQL = text(
    """
    INSERT INTO agent_logs (
        id,
        request_id,
        trip_id,
        raw_prompt,
        has_current_location,
        llm_status,
        llm_provider,
        llm_model,
        llm_latency_ms,
        raw_llm_response,
        parsed_intent,
        attempts_payload,
        trip_status,
        resolved_stops,
        unresolved_stops,
        error_code,
        error_message
    )
    VALUES (
        CAST(:id AS uuid),
        :request_id,
        CAST(:trip_id AS uuid),
        :raw_prompt,
        :has_current_location,
        :llm_status,
        :llm_provider,
        :llm_model,
        :llm_latency_ms,
        :raw_llm_response,
        CAST(:parsed_intent AS jsonb),
        CAST(:attempts_payload AS jsonb),
        :trip_status,
        CAST(:resolved_stops AS jsonb),
        CAST(:unresolved_stops AS jsonb),
        :error_code,
        :error_message
    )
    RETURNING
        id,
        request_id,
        trip_id,
        raw_prompt,
        has_current_location,
        llm_status,
        llm_provider,
        llm_model,
        llm_latency_ms,
        raw_llm_response,
        parsed_intent,
        attempts_payload,
        trip_status,
        resolved_stops,
        unresolved_stops,
        error_code,
        error_message,
        review_verdict,
        review_note,
        reviewed_by,
        reviewed_at,
        created_at
    """
)

_SELECT_COLUMNS = """
    id,
    request_id,
    trip_id,
    raw_prompt,
    has_current_location,
    llm_status,
    llm_provider,
    llm_model,
    llm_latency_ms,
    raw_llm_response,
    parsed_intent,
    attempts_payload,
    trip_status,
    resolved_stops,
    unresolved_stops,
    error_code,
    error_message,
    review_verdict,
    review_note,
    reviewed_by,
    reviewed_at,
    created_at
"""

_GET_LOG_BY_ID_SQL = text(
    f"""
    SELECT {_SELECT_COLUMNS}
    FROM agent_logs
    WHERE id = CAST(:id AS uuid)
    """
)

_SUMMARY_METRICS_SQL = text(
    """
    SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE review_verdict = 'unreviewed') AS unreviewed,
        COUNT(*) FILTER (WHERE review_verdict = 'correct') AS correct,
        COUNT(*) FILTER (WHERE review_verdict = 'incorrect') AS incorrect,
        COUNT(*) FILTER (WHERE review_verdict = 'partial') AS partial,
        COUNT(*) FILTER (WHERE llm_status = 'error') AS llm_errors,
        COUNT(*) FILTER (WHERE trip_status = 'needs_disambiguation') AS disambiguation_count
    FROM agent_logs
    """
)

_UPDATE_REVIEW_SQL = text(
    f"""
    UPDATE agent_logs
    SET
        review_verdict = :review_verdict,
        review_note = :review_note,
        reviewed_by = :reviewed_by,
        reviewed_at = NOW()
    WHERE id = CAST(:id AS uuid)
    RETURNING {_SELECT_COLUMNS}
    """
)


def _decode_json_field(raw_value: Any, default: Any) -> Any:
    if raw_value is None:
        return default
    if isinstance(raw_value, str):
        return json.loads(raw_value)
    return raw_value


def _row_to_item(row: Any) -> AgentLogItem:
    raw_id = row["id"]
    log_uuid = raw_id if isinstance(raw_id, UUID) else UUID(str(raw_id))
    raw_trip_id = row["trip_id"]
    trip_uuid = (
        None
        if raw_trip_id is None
        else (raw_trip_id if isinstance(raw_trip_id, UUID) else UUID(str(raw_trip_id)))
    )

    parsed_intent = _decode_json_field(row["parsed_intent"], None)
    raw_attempts = _decode_json_field(row["attempts_payload"], [])
    attempts = [LLMAttemptTrace.model_validate(entry) for entry in raw_attempts]
    resolved_stops = _decode_json_field(row["resolved_stops"], [])
    unresolved_stops = _decode_json_field(row["unresolved_stops"], [])

    return AgentLogItem(
        id=log_uuid,
        request_id=row["request_id"],
        trip_id=trip_uuid,
        raw_prompt=row["raw_prompt"],
        has_current_location=bool(row["has_current_location"]),
        llm_status=row["llm_status"],
        llm_provider=row["llm_provider"],
        llm_model=row["llm_model"],
        llm_latency_ms=float(row["llm_latency_ms"]),
        raw_llm_response=row["raw_llm_response"],
        parsed_intent=parsed_intent,
        attempts=attempts,
        trip_status=row["trip_status"],
        resolved_stops=resolved_stops,
        unresolved_stops=unresolved_stops,
        error_code=row["error_code"],
        error_message=row["error_message"],
        review_verdict=row["review_verdict"],
        review_note=row["review_note"],
        reviewed_by=row["reviewed_by"],
        reviewed_at=row["reviewed_at"],
        created_at=row["created_at"],
    )


async def ensure_agent_logs_schema(target_engine: AsyncEngine) -> None:
    """Create the agent_logs table and indexes idempotently when PostgreSQL is reachable."""
    try:
        async with target_engine.begin() as conn:
            for statement in _ENSURE_AGENT_LOGS_DDL:
                await conn.execute(text(statement))
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        logger.warning(
            "agent_logs_schema_ensure_skipped",
            error=str(exc),
            error_type=type(exc).__name__,
        )


class AgentLogRepository:
    """Async repository managing agent audit log persistence and admin investigation queries."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create_log(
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
        log_id: UUID | None = None,
    ) -> AgentLogItem:
        """Persist an agent execution trace in its own committed transaction."""
        assigned_id = log_id or uuid.uuid4()
        parsed_intent_json = (
            json.dumps(parsed_intent, ensure_ascii=False) if parsed_intent is not None else None
        )
        attempts_json = json.dumps(
            [item.model_dump(mode="json") for item in attempts],
            ensure_ascii=False,
        )
        resolved_json = json.dumps(list(resolved_stops), ensure_ascii=False)
        unresolved_json = json.dumps(list(unresolved_stops), ensure_ascii=False)

        row = (
            await self._session.execute(
                _INSERT_AGENT_LOG_SQL,
                {
                    "id": str(assigned_id),
                    "request_id": request_id,
                    "trip_id": str(trip_id) if trip_id is not None else None,
                    "raw_prompt": raw_prompt,
                    "has_current_location": has_current_location,
                    "llm_status": llm_status,
                    "llm_provider": llm_provider,
                    "llm_model": llm_model,
                    "llm_latency_ms": float(llm_latency_ms),
                    "raw_llm_response": raw_llm_response,
                    "parsed_intent": parsed_intent_json,
                    "attempts_payload": attempts_json,
                    "trip_status": trip_status,
                    "resolved_stops": resolved_json,
                    "unresolved_stops": unresolved_json,
                    "error_code": error_code,
                    "error_message": error_message,
                },
            )
        ).mappings().one()
        await self._session.commit()
        return _row_to_item(row)

    async def list_logs(
        self,
        *,
        q: str | None = None,
        llm_status: AgentLogLLMStatus | None = None,
        trip_status: AgentLogTripStatus | None = None,
        review_verdict: ReviewVerdict | None = None,
        provider: str | None = None,
        limit: int = 30,
        offset: int = 0,
    ) -> tuple[list[AgentLogItem], int, AgentLogSummaryMetrics]:
        """Query paginated agent logs with parameterized filters and global summary metrics."""
        conditions: list[str] = []
        params: dict[str, Any] = {"limit": limit, "offset": offset}

        if q and q.strip():
            conditions.append(
                "(raw_prompt ILIKE :q OR COALESCE(raw_llm_response, '') ILIKE :q "
                "OR request_id ILIKE :q OR COALESCE(review_note, '') ILIKE :q)"
            )
            params["q"] = f"%{q.strip()}%"

        if llm_status is not None:
            conditions.append("llm_status = :llm_status")
            params["llm_status"] = llm_status

        if trip_status is not None:
            conditions.append("trip_status = :trip_status")
            params["trip_status"] = trip_status

        if review_verdict is not None:
            conditions.append("review_verdict = :review_verdict")
            params["review_verdict"] = review_verdict

        if provider and provider.strip():
            conditions.append("llm_provider = :provider")
            params["provider"] = provider.strip()

        where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""

        count_sql = text(f"SELECT COUNT(*) AS total FROM agent_logs {where_clause}")
        list_sql = text(
            f"""
            SELECT {_SELECT_COLUMNS}
            FROM agent_logs
            {where_clause}
            ORDER BY created_at DESC
            LIMIT :limit OFFSET :offset
            """
        )

        total_row = (await self._session.execute(count_sql, params)).mappings().one()
        rows = (await self._session.execute(list_sql, params)).mappings().all()
        summary_row = (await self._session.execute(_SUMMARY_METRICS_SQL)).mappings().one()

        summary = AgentLogSummaryMetrics(
            total=int(summary_row["total"] or 0),
            unreviewed=int(summary_row["unreviewed"] or 0),
            correct=int(summary_row["correct"] or 0),
            incorrect=int(summary_row["incorrect"] or 0),
            partial=int(summary_row["partial"] or 0),
            llm_errors=int(summary_row["llm_errors"] or 0),
            disambiguation_count=int(summary_row["disambiguation_count"] or 0),
        )
        return ([_row_to_item(row) for row in rows], int(total_row["total"] or 0), summary)

    async def get_log_by_id(self, log_id: UUID) -> AgentLogItem | None:
        """Fetch a single agent log record by UUID."""
        row = (
            await self._session.execute(_GET_LOG_BY_ID_SQL, {"id": str(log_id)})
        ).mappings().one_or_none()
        if row is None:
            return None
        return _row_to_item(row)

    async def update_review(
        self,
        log_id: UUID,
        *,
        review_verdict: ReviewVerdict,
        review_note: str | None,
        reviewed_by: str,
    ) -> AgentLogItem | None:
        """Persist an admin accuracy verdict and investigation note for a log entry."""
        row = (
            await self._session.execute(
                _UPDATE_REVIEW_SQL,
                {
                    "id": str(log_id),
                    "review_verdict": review_verdict,
                    "review_note": review_note,
                    "reviewed_by": reviewed_by,
                },
            )
        ).mappings().one_or_none()
        if row is None:
            return None
        await self._session.commit()
        return _row_to_item(row)
