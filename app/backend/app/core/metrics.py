"""Thread-safe in-process observability counters and stage latency accumulators."""

from __future__ import annotations

from collections import defaultdict
from threading import Lock

TRACKED_STAGES: tuple[str, ...] = ("llm_parse", "geocode", "routing", "db_persist")


class MetricsRegistry:
    """In-memory counter and stage-timing registry exposed via /api/v1/metrics."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._requests_total: dict[str, int] = defaultdict(int)
        self._trip_plans_total = 0
        self._trip_plan_osrm_total = 0
        self._trip_plan_fallback_haversine_total = 0
        self._trip_plan_unresolved_total = 0
        self._geocode_requests_total = 0
        self._geocode_cache_hits_total = 0
        self._route_cache_hits_total = 0
        self._llm_parse_calls_total = 0
        self._llm_parse_failures_total = 0
        self._rate_limit_rejected_total = 0
        self._stage_duration_ms_sum: dict[str, float] = {stage: 0.0 for stage in TRACKED_STAGES}
        self._stage_duration_ms_count: dict[str, int] = {stage: 0 for stage in TRACKED_STAGES}

    def record_http_request(self, method: str, endpoint: str, status_code: int) -> None:
        """Increment request counter partitioned by HTTP method, route template, and status."""
        metric_key = f"{method.upper()} {endpoint} {status_code}"
        with self._lock:
            self._requests_total[metric_key] += 1

    def record_trip_plan(self, outcome: str) -> None:
        """Record a completed trip-plan outcome ('osrm', 'fallback_haversine', or 'unresolved')."""
        with self._lock:
            self._trip_plans_total += 1
            if outcome == "osrm":
                self._trip_plan_osrm_total += 1
            elif outcome == "fallback_haversine":
                self._trip_plan_fallback_haversine_total += 1
            elif outcome == "unresolved":
                self._trip_plan_unresolved_total += 1

    def record_geocode_request(self, *, cache_hit: bool) -> None:
        """Record a geocoding lookup and whether Redis served the result."""
        with self._lock:
            self._geocode_requests_total += 1
            if cache_hit:
                self._geocode_cache_hits_total += 1

    def record_route_cache_hit(self) -> None:
        """Record a Redis cache hit for an OSRM route plan."""
        with self._lock:
            self._route_cache_hits_total += 1

    def record_llm_parse_call(self) -> None:
        """Record an invocation of the external LLM stop parser."""
        with self._lock:
            self._llm_parse_calls_total += 1

    def record_llm_parse_failure(self) -> None:
        """Record a failed LLM stop-parsing attempt."""
        with self._lock:
            self._llm_parse_failures_total += 1

    def record_rate_limit_rejected(self) -> None:
        """Record a request rejected with HTTP 429 by the Redis rate limiter."""
        with self._lock:
            self._rate_limit_rejected_total += 1

    def record_stage_duration(self, stage: str, duration_ms: float) -> None:
        """Accumulate execution latency in milliseconds for a named pipeline stage."""
        safe_duration = max(0.0, float(duration_ms))
        with self._lock:
            if stage not in self._stage_duration_ms_sum:
                self._stage_duration_ms_sum[stage] = 0.0
                self._stage_duration_ms_count[stage] = 0
            self._stage_duration_ms_sum[stage] += safe_duration
            self._stage_duration_ms_count[stage] += 1

    def snapshot(self) -> dict[str, object]:
        """Return a consistent point-in-time dictionary of all counters and averages."""
        with self._lock:
            stage_sums = {
                stage: round(total, 2) for stage, total in self._stage_duration_ms_sum.items()
            }
            stage_counts = dict(self._stage_duration_ms_count)
            stage_averages = {
                stage: (
                    round(stage_sums[stage] / stage_counts[stage], 2)
                    if stage_counts[stage] > 0
                    else 0.0
                )
                for stage in stage_sums
            }
            return {
                "requests_total": dict(sorted(self._requests_total.items())),
                "trip_plans_total": self._trip_plans_total,
                "trip_plan_osrm_total": self._trip_plan_osrm_total,
                "trip_plan_fallback_haversine_total": self._trip_plan_fallback_haversine_total,
                "trip_plan_unresolved_total": self._trip_plan_unresolved_total,
                "geocode_requests_total": self._geocode_requests_total,
                "geocode_cache_hits_total": self._geocode_cache_hits_total,
                "route_cache_hits_total": self._route_cache_hits_total,
                "llm_parse_calls_total": self._llm_parse_calls_total,
                "llm_parse_failures_total": self._llm_parse_failures_total,
                "rate_limit_rejected_total": self._rate_limit_rejected_total,
                "stage_duration_ms_sum": stage_sums,
                "stage_duration_ms_count": stage_counts,
                "stage_duration_ms_avg": stage_averages,
            }
