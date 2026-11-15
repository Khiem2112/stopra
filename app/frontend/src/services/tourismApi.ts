import { requestJson } from './api';
import type {
  Account, DayPlanRequest, DayPlanResponse, HistoryPage, PublicSnapshot,
  SavedTrip, ShareStatus, TourismPlace,
} from '../types/tourism';

export async function findTourismPlaces(q: string, signal?: AbortSignal): Promise<TourismPlace[]> {
  const result = await requestJson<{ places: TourismPlace[] }>(`/tourism/places?${new URLSearchParams({ q })}`, { signal });
  return result.places;
}
export async function planDay(payload: DayPlanRequest, signal?: AbortSignal): Promise<DayPlanResponse> {
  return requestJson('/tourism/plan', { method: 'POST', body: JSON.stringify(payload), signal });
}
export async function getAccount(signal?: AbortSignal): Promise<Account> {
  return requestJson('/accounts/me', { signal });
}
export async function authenticate(mode: 'login' | 'register', email: string, password: string): Promise<Account> {
  return requestJson(`/accounts/${mode}`, { method: 'POST', body: JSON.stringify({ email, password }) });
}
export async function logoutAccount(): Promise<void> {
  await requestJson('/accounts/logout', { method: 'POST' });
}
export async function saveDay(name: string, result: DayPlanResponse, alternativeId: string): Promise<SavedTrip> {
  return requestJson('/history', { method: 'POST', body: JSON.stringify({ name,
    plan_id: result.plan_id, plan_token: result.plan_token, alternative_id: alternativeId }) });
}
export async function getHistory(params: URLSearchParams, signal?: AbortSignal): Promise<HistoryPage> {
  return requestJson(`/history?${params}`, { signal });
}
export async function getSavedTrip(id: string, signal?: AbortSignal): Promise<SavedTrip> {
  return requestJson(`/history/${encodeURIComponent(id)}`, { signal });
}
export async function updateSavedTrip(id: string, changes: { name?: string; archived?: boolean }): Promise<SavedTrip> {
  return requestJson(`/history/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(changes) });
}
export async function replanSavedTrip(id: string, startAt: string, signal?: AbortSignal): Promise<DayPlanResponse> {
  return requestJson(`/history/${encodeURIComponent(id)}/replan`, {
    method: 'POST', body: JSON.stringify({ start_at: startAt }), signal,
  });
}
export async function getSharePreview(id: string): Promise<PublicSnapshot> {
  return requestJson(`/history/${encodeURIComponent(id)}/share-preview`);
}
export async function createShare(id: string): Promise<{ id: string; path: string; expires_at: string }> {
  return requestJson(`/history/${encodeURIComponent(id)}/shares`, { method: 'POST' });
}
export async function getShares(id: string): Promise<ShareStatus[]> {
  const result = await requestJson<{ items: ShareStatus[] }>(`/history/${encodeURIComponent(id)}/shares`);
  return result.items;
}
export async function revokeShare(tripId: string, shareId: string): Promise<void> {
  await requestJson(`/history/${encodeURIComponent(tripId)}/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
}
export async function getPublicShare(token: string, signal?: AbortSignal): Promise<{ snapshot: PublicSnapshot; expires_at: string }> {
  return requestJson(`/shared/${encodeURIComponent(token)}`, { signal });
}
