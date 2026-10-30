"""Pydantic v2 contracts for protected admin authentication and agent log inspection."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.prompt_parser import LLMAttemptTrace

AgentLogLLMStatus = Literal["ok", "error"]
AgentLogTripStatus = Literal["planned", "needs_disambiguation", "llm_error", "routing_error"]
ReviewVerdict = Literal["unreviewed", "correct", "incorrect", "partial"]


class AdminLoginRequest(BaseModel):
    """Credentials payload submitted to the admin session login endpoint."""

    model_config = ConfigDict(extra="forbid")

    username: str = Field(..., min_length=1, max_length=128)
    password: str = Field(..., min_length=1, max_length=256)


class AdminSessionResponse(BaseModel):
    """Authenticated admin session metadata returned to the inspector client."""

    username: str
    expires_at: datetime


class AgentLogReviewUpdateRequest(BaseModel):
    """Admin evaluation verdict and optional investigation note for an agent log entry."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    review_verdict: ReviewVerdict
    review_note: str | None = Field(default=None, max_length=2000)


class AgentLogSummaryMetrics(BaseModel):
    """Aggregate counters across all persisted agent log entries."""

    total: int = Field(ge=0)
    unreviewed: int = Field(ge=0)
    correct: int = Field(ge=0)
    incorrect: int = Field(ge=0)
    partial: int = Field(ge=0)
    llm_errors: int = Field(ge=0)
    disambiguation_count: int = Field(ge=0)


class AgentLogItem(BaseModel):
    """Full audit record linking user prompt, raw agent response, resolution, and verdict."""

    id: UUID
    request_id: str
    trip_id: UUID | None = None
    raw_prompt: str
    has_current_location: bool
    llm_status: AgentLogLLMStatus
    llm_provider: str | None = None
    llm_model: str | None = None
    llm_latency_ms: float = Field(ge=0.0)
    raw_llm_response: str | None = None
    parsed_intent: dict[str, Any] | None = None
    attempts: list[LLMAttemptTrace] = Field(default_factory=list)
    trip_status: AgentLogTripStatus
    resolved_stops: list[dict[str, Any]] = Field(default_factory=list)
    unresolved_stops: list[dict[str, Any]] = Field(default_factory=list)
    error_code: str | None = None
    error_message: str | None = None
    review_verdict: ReviewVerdict = "unreviewed"
    review_note: str | None = None
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    created_at: datetime


class AgentLogListResponse(BaseModel):
    """Paginated agent log list with global review summary metrics."""

    items: list[AgentLogItem]
    total: int = Field(ge=0)
    limit: int = Field(ge=1)
    offset: int = Field(ge=0)
    summary: AgentLogSummaryMetrics
