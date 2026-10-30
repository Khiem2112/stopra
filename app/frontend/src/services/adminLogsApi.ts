import { requestJson } from './api';
import type {
  AdminSession,
  AgentLogFilterState,
  AgentLogItem,
  AgentLogListResponse,
  AgentLogReviewUpdatePayload,
} from '../types/adminLogs';

export async function fetchAdminSession(signal?: AbortSignal): Promise<AdminSession> {
  return requestJson<AdminSession>('/admin/me', {
    method: 'GET',
    signal,
  });
}

export async function loginAdmin(
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<AdminSession> {
  return requestJson<AdminSession>('/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
    signal,
  });
}

export async function logoutAdmin(): Promise<void> {
  await requestJson<{ status: string }>('/admin/logout', {
    method: 'POST',
  });
}

export async function fetchAgentLogs(
  filters: AgentLogFilterState,
  signal?: AbortSignal,
): Promise<AgentLogListResponse> {
  const params = new URLSearchParams();
  if (filters.q.trim()) {
    params.set('q', filters.q.trim());
  }
  if (filters.llmStatus) {
    params.set('llm_status', filters.llmStatus);
  }
  if (filters.tripStatus) {
    params.set('trip_status', filters.tripStatus);
  }
  if (filters.reviewVerdict) {
    params.set('review_verdict', filters.reviewVerdict);
  }
  if (filters.provider.trim()) {
    params.set('provider', filters.provider.trim());
  }
  params.set('limit', String(filters.limit));
  params.set('offset', String(filters.offset));

  return requestJson<AgentLogListResponse>(`/admin/agent-logs?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function updateAgentLogReview(
  logId: string,
  payload: AgentLogReviewUpdatePayload,
  signal?: AbortSignal,
): Promise<AgentLogItem> {
  return requestJson<AgentLogItem>(`/admin/agent-logs/${encodeURIComponent(logId)}/review`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
    signal,
  });
}
