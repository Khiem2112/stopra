import type { RouteHistoryItem, TripPlanResponse } from '../types/trip';

export const ROUTE_HISTORY_STORAGE_KEY = 'stopra.route_history.v1';
export const MAX_ROUTE_HISTORY_ITEMS = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidStop(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    typeof value.lat === 'number' &&
    Number.isFinite(value.lat) &&
    typeof value.lng === 'number' &&
    Number.isFinite(value.lng) &&
    typeof value.order_index === 'number'
  );
}

function isValidPlannedTrip(value: unknown): value is TripPlanResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.status === 'planned' &&
    Array.isArray(value.stops) &&
    value.stops.length >= 2 &&
    value.stops.every(isValidStop) &&
    typeof value.total_distance_meters === 'number' &&
    typeof value.total_duration_seconds === 'number'
  );
}

function isValidRouteHistoryItem(value: unknown): value is RouteHistoryItem {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.title === 'string' &&
    value.title.length > 0 &&
    (typeof value.prompt === 'string' || value.prompt === null) &&
    typeof value.savedAt === 'string' &&
    value.savedAt.length > 0 &&
    isValidPlannedTrip(value.trip)
  );
}

export function buildRouteHistoryTitle(trip: TripPlanResponse): string {
  const labels = trip.stops
    .map((stop) => stop.label.trim())
    .filter((label) => label.length > 0);
  if (labels.length === 0) {
    return 'Tuyến đường đã đi';
  }
  return labels.join(' -> ');
}

function buildRouteSignature(trip: TripPlanResponse): string {
  return trip.stops
    .map((stop) => `${stop.label.trim().toLowerCase()}@${stop.lat.toFixed(4)},${stop.lng.toFixed(4)}`)
    .join('|');
}

function createHistoryId(trip: TripPlanResponse): string {
  if (trip.trip_id) {
    return trip.trip_id;
  }
  if (trip.request_id) {
    return `${trip.request_id}-${Date.now()}`;
  }
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `route-${Date.now()}`;
}

export function createRouteHistoryItem(
  trip: TripPlanResponse,
  prompt: string | null = null,
  savedAt: string = new Date().toISOString(),
): RouteHistoryItem {
  const cleanedPrompt = prompt?.trim() ? prompt.trim() : null;
  return {
    id: createHistoryId(trip),
    title: buildRouteHistoryTitle(trip),
    prompt: cleanedPrompt,
    savedAt,
    trip,
  };
}

export function upsertRouteHistoryItem(
  items: RouteHistoryItem[],
  nextItem: RouteHistoryItem,
  maxItems: number = MAX_ROUTE_HISTORY_ITEMS,
): RouteHistoryItem[] {
  const nextSignature = buildRouteSignature(nextItem.trip);
  const filtered = items.filter(
    (item) => item.id !== nextItem.id && buildRouteSignature(item.trip) !== nextSignature,
  );
  return [nextItem, ...filtered].slice(0, maxItems);
}

export function readRouteHistory(storage?: Storage | null): RouteHistoryItem[] {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) {
    return [];
  }
  try {
    const raw = target.getItem(ROUTE_HISTORY_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidRouteHistoryItem).slice(0, MAX_ROUTE_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

export function writeRouteHistory(items: RouteHistoryItem[], storage?: Storage | null): void {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) {
    return;
  }
  try {
    target.setItem(
      ROUTE_HISTORY_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_ROUTE_HISTORY_ITEMS)),
    );
  } catch {
    // Ignore storage quota or privacy-mode write failures so routing stays uninterrupted.
  }
}
