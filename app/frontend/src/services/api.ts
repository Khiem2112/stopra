import type {
  AddStopToRouteRequest,
  AddStopToRouteResponse,
  CategoryNearbyResult,
  ExplicitTripPlanRequest,
  GeocodeSearchResult,
  HealthStatus,
  PromptTripPlanRequest,
  TripPlanResponse,
} from '../types/trip';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api/v1').replace(/\/+$/, '');

export class ApiClientError extends Error {
  readonly code: string | null;
  readonly requestId: string | null;

  constructor(message: string, code: string | null = null, requestId: string | null = null) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.requestId = requestId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractApiError(payload: unknown): {
  code: string | null;
  message: string | null;
  requestId: string | null;
} {
  if (!isRecord(payload)) {
    return { code: null, message: null, requestId: null };
  }

  const code = typeof payload.code === 'string' ? payload.code : null;
  const requestId = typeof payload.request_id === 'string' ? payload.request_id : null;

  if (typeof payload.message === 'string' && payload.message.trim().length > 0) {
    return { code, message: payload.message, requestId };
  }

  if (typeof payload.detail === 'string' && payload.detail.trim().length > 0) {
    return { code, message: payload.detail, requestId };
  }

  if (Array.isArray(payload.detail) && payload.detail.length > 0) {
    const first = payload.detail[0];
    if (isRecord(first) && typeof first.msg === 'string') {
      return { code, message: first.msg, requestId };
    }
  }

  return { code, message: null, requestId };
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError(
      'Không thể kết nối đến máy chủ Stopra.',
      'NETWORK_ERROR',
      null,
    );
  }

  if (response.ok) {
    return response;
  }

  const extracted = extractApiError(await readJson(response));
  throw new ApiClientError(
    extracted.message ?? 'Yêu cầu không thành công. Vui lòng thử lại.',
    extracted.code,
    extracted.requestId,
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    return null;
  }
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  return await readJson(await request(path, init)) as T;
}

export async function fetchBackendHealth(signal?: AbortSignal): Promise<HealthStatus> {
  return requestJson<HealthStatus>('/health', {
    method: 'GET',
    signal,
  });
}

export async function searchPlaces(
  query: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<GeocodeSearchResult> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(limit),
  });
  return requestJson<GeocodeSearchResult>(`/geocode?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function searchPlacesNearLandmark(
  category: string,
  landmark: string,
  radiusMeters = 1000,
  limit = 5,
  signal?: AbortSignal,
): Promise<CategoryNearbyResult> {
  const params = new URLSearchParams({
    category: category.trim(),
    landmark: landmark.trim(),
    radius_meters: String(radiusMeters),
    limit: String(limit),
  });
  return requestJson<CategoryNearbyResult>(`/geocode?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function planTripFromPrompt(
  payload: PromptTripPlanRequest,
  signal?: AbortSignal,
): Promise<TripPlanResponse> {
  return requestJson<TripPlanResponse>('/trips/plan', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export async function planTripFromStops(
  payload: ExplicitTripPlanRequest,
  signal?: AbortSignal,
): Promise<TripPlanResponse> {
  return requestJson<TripPlanResponse>('/trips/plan', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export async function addStopToRoute(
  payload: AddStopToRouteRequest,
  signal?: AbortSignal,
): Promise<AddStopToRouteResponse> {
  return requestJson<AddStopToRouteResponse>('/trips/add-stop', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}
