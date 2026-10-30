export type ReviewVerdict = 'unreviewed' | 'correct' | 'incorrect' | 'partial';

export type AgentLogLLMStatus = 'ok' | 'error';

export type AgentLogTripStatus =
  | 'planned'
  | 'needs_disambiguation'
  | 'llm_error'
  | 'routing_error';

export type AdminSession = {
  username: string;
  expires_at: string;
};

export type LLMAttemptTrace = {
  provider: string;
  model: string;
  attempt: number;
  outcome: string;
  http_status: number | null;
  raw_response_text: string | null;
  error_detail: string | null;
  latency_ms: number;
};

export type AgentLogSummaryMetrics = {
  total: number;
  unreviewed: number;
  correct: number;
  incorrect: number;
  partial: number;
  llm_errors: number;
  disambiguation_count: number;
};

export type AgentLogItem = {
  id: string;
  request_id: string;
  trip_id: string | null;
  raw_prompt: string;
  has_current_location: boolean;
  llm_status: AgentLogLLMStatus;
  llm_provider: string | null;
  llm_model: string | null;
  llm_latency_ms: number;
  raw_llm_response: string | null;
  parsed_intent: Record<string, unknown> | null;
  attempts: LLMAttemptTrace[];
  trip_status: AgentLogTripStatus;
  resolved_stops: Array<Record<string, unknown>>;
  unresolved_stops: Array<Record<string, unknown>>;
  error_code: string | null;
  error_message: string | null;
  review_verdict: ReviewVerdict;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
};

export type AgentLogListResponse = {
  items: AgentLogItem[];
  total: number;
  limit: number;
  offset: number;
  summary: AgentLogSummaryMetrics;
};

export type AgentLogFilterState = {
  q: string;
  llmStatus: '' | AgentLogLLMStatus;
  tripStatus: '' | AgentLogTripStatus;
  reviewVerdict: '' | ReviewVerdict;
  provider: string;
  limit: number;
  offset: number;
};

export type AgentLogReviewUpdatePayload = {
  review_verdict: ReviewVerdict;
  review_note: string | null;
};
