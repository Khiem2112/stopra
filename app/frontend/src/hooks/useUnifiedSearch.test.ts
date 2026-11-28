import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryNearbyResult, GeocodeSearchResult, PlaceCandidate } from '../types/trip';

const mockApi = vi.hoisted(() => ({
  searchPlaces: vi.fn(),
  searchPlacesNearLandmark: vi.fn(),
}));

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    searchPlaces: mockApi.searchPlaces,
    searchPlacesNearLandmark: mockApi.searchPlacesNearLandmark,
  };
});

import { ApiClientError } from '../services/api';
import { useUnifiedSearch } from './useUnifiedSearch';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const LANDMARK_81: PlaceCandidate = {
  id: 1,
  name: 'Landmark 81',
  category: 'landmark',
  address: '720A Điện Biên Phủ, Bình Thạnh',
  lat: 10.7949,
  lng: 106.7219,
  confidence: 0.98,
  distance_meters: null,
  source: 'postgis_direct',
};

const CAFE_NEAR_DUC_BA: PlaceCandidate = {
  id: 21,
  name: 'Highlands Coffee Đức Bà',
  category: 'cafe',
  address: '01 Công xã Paris, Quận 1',
  lat: 10.7798,
  lng: 106.6991,
  confidence: 0.94,
  distance_meters: 85,
  source: 'postgis_category_nearby',
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useUnifiedSearch', () => {
  it('debounces typing, aborts previous requests, and ignores out-of-order late responses', async () => {
    const firstReq = deferred<GeocodeSearchResult>();
    const secondReq = deferred<GeocodeSearchResult>();
    const signals: (AbortSignal | undefined)[] = [];

    mockApi.searchPlaces.mockImplementation((_q: string, _limit: number, signal?: AbortSignal) => {
      signals.push(signal);
      return signals.length === 1 ? firstReq.promise : secondReq.promise;
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();

    const { result } = renderHook(() =>
      useUnifiedSearch({
        hasActiveRoute: false,
        onSelectPlace,
        onPlanRoute,
        debounceMs: 200,
      }),
    );

    act(() => {
      result.current.handleInputChange('Ben');
    });
    expect(mockApi.searchPlaces).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(mockApi.searchPlaces).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // User types a new query before first request resolves
    act(() => {
      result.current.handleInputChange('Landmark 81');
    });
    expect(signals[0]?.aborted).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(mockApi.searchPlaces).toHaveBeenCalledTimes(2);

    // Second request resolves first
    await act(async () => {
      secondReq.resolve({
        query: 'Landmark 81',
        normalized_query: 'landmark 81',
        candidates: [LANDMARK_81],
        resolved: true,
        best_match: LANDMARK_81,
        cache_hit: false,
        needs_disambiguation: false,
      });
      await Promise.resolve();
    });

    expect(result.current.panel).toMatchObject({
      kind: 'suggestions',
      query: 'Landmark 81',
      isLiveAutocomplete: true,
    });

    // Late first response resolves after second — must be ignored
    await act(async () => {
      firstReq.resolve({
        query: 'Ben',
        normalized_query: 'ben',
        candidates: [
          {
            ...LANDMARK_81,
            id: 99,
            name: 'Chợ Bến Thành',
          },
        ],
        resolved: true,
        best_match: { ...LANDMARK_81, id: 99, name: 'Chợ Bến Thành' },
        cache_hit: false,
        needs_disambiguation: false,
      });
      await Promise.resolve();
    });

    expect(result.current.panel).toMatchObject({
      kind: 'suggestions',
      query: 'Landmark 81',
    });
    if (result.current.panel.kind === 'suggestions') {
      expect(result.current.panel.candidates[0]?.name).toBe('Landmark 81');
    }
  });

  it('auto-selects a confident single match on submit without calling route planning', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [LANDMARK_81],
      resolved: true,
      best_match: LANDMARK_81,
      cache_hit: false,
      needs_disambiguation: false,
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: true, onSelectPlace, onPlanRoute }),
    );

    await act(async () => {
      await result.current.submitQuery('Landmark 81');
    });

    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(onSelectPlace).toHaveBeenCalledTimes(1);
    expect(onSelectPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Landmark 81',
        origin: 'search_result',
        lat: 10.7949,
        lng: 106.7219,
      }),
    );
    expect(result.current.panel.kind).toBe('idle');
  });

  it('uses category + landmark geocode branch and shows PostGIS candidates without calling route planning', async () => {
    const nearbyResult: CategoryNearbyResult = {
      category: 'cafe',
      landmark_query: 'Nhà thờ Đức Bà',
      landmark: {
        id: 5,
        name: 'Nhà thờ Đức Bà',
        category: 'landmark',
        address: '01 Công xã Paris, Quận 1',
        lat: 10.7798,
        lng: 106.699,
        confidence: 0.99,
        distance_meters: null,
        source: 'postgis_direct',
      },
      candidates: [CAFE_NEAR_DUC_BA],
      resolved: true,
      best_match: CAFE_NEAR_DUC_BA,
      radius_meters: 1000,
      cache_hit: false,
    };
    mockApi.searchPlacesNearLandmark.mockResolvedValueOnce(nearbyResult);

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute }),
    );

    await act(async () => {
      await result.current.submitQuery('Quán cà phê gần Nhà thờ Đức Bà');
    });

    expect(mockApi.searchPlacesNearLandmark).toHaveBeenCalledWith(
      'Quán cà phê',
      'Nhà thờ Đức Bà',
      1000,
      5,
      expect.any(AbortSignal),
    );
    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(onSelectPlace).not.toHaveBeenCalled();
    expect(result.current.panel).toMatchObject({
      kind: 'suggestions',
      mode: 'nearby',
      landmarkName: 'Nhà thờ Đức Bà',
      candidates: [CAFE_NEAR_DUC_BA],
    });
  });

  it('routes clear multi-stop prompts directly to onPlanRoute without geocoding from frontend', async () => {
    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute }),
    );

    const prompt = 'Từ Chợ Bến Thành, ghé Nhà thờ Đức Bà rồi đến Landmark 81';
    await act(async () => {
      await result.current.submitQuery(prompt);
    });

    expect(onPlanRoute).toHaveBeenCalledWith(prompt);
    expect(mockApi.searchPlaces).not.toHaveBeenCalled();
    expect(mockApi.searchPlacesNearLandmark).not.toHaveBeenCalled();
  });

  it('exposes ambiguous intent chooser and supports both place search and route plan choices', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [LANDMARK_81],
      resolved: true,
      best_match: LANDMARK_81,
      cache_hit: false,
      needs_disambiguation: false,
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute }),
    );

    await act(async () => {
      await result.current.submitQuery('Đi Landmark 81');
    });

    expect(result.current.panel).toMatchObject({
      kind: 'ambiguous_intent',
      rawInput: 'Đi Landmark 81',
      placeQuery: 'Landmark 81',
    });
    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(mockApi.searchPlaces).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.choosePlaceSearchFromAmbiguous();
    });
    expect(onSelectPlace).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.submitQuery('Chợ Bến Thành và Landmark 81');
    });
    expect(result.current.panel.kind).toBe('ambiguous_intent');

    act(() => {
      result.current.chooseRoutePlanFromAmbiguous();
    });
    expect(onPlanRoute).toHaveBeenCalledWith('Chợ Bến Thành và Landmark 81');
  });

  it('surfaces error panel on network failure and retries the exact same query cleanly', async () => {
    mockApi.searchPlaces
      .mockRejectedValueOnce(new ApiClientError('Không thể kết nối', 'NETWORK_ERROR', null))
      .mockResolvedValueOnce({
        query: 'Landmark 81',
        normalized_query: 'landmark 81',
        candidates: [LANDMARK_81],
        resolved: true,
        best_match: LANDMARK_81,
        cache_hit: false,
        needs_disambiguation: false,
      });

    const onSelectPlace = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute: vi.fn() }),
    );

    await act(async () => {
      await result.current.submitQuery('Landmark 81');
    });
    expect(result.current.panel).toMatchObject({
      kind: 'error',
      code: 'NETWORK_ERROR',
      query: 'Landmark 81',
    });

    await act(async () => {
      await result.current.retrySearch();
    });
    expect(onSelectPlace).toHaveBeenCalledTimes(1);
    expect(result.current.panel.kind).toBe('idle');
  });

  it('resolves directions-from-here destination via PostGIS and emphasizes directions action instead of planning immediately', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [LANDMARK_81],
      resolved: true,
      best_match: LANDMARK_81,
      cache_hit: false,
      needs_disambiguation: false,
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute }),
    );

    await act(async () => {
      await result.current.submitQuery('Chỉ đường từ đây đến Landmark 81');
    });

    expect(mockApi.searchPlaces).toHaveBeenCalledWith('Landmark 81', 5, expect.any(AbortSignal));
    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(onSelectPlace).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Landmark 81', origin: 'search_result' }),
      { emphasizeDirectionsFromHere: true },
    );
  });

  it('asks the user to pick an ambiguous directions-from-here destination before opening emphasized PlaceCard', async () => {
    const branchA: PlaceCandidate = {
      ...LANDMARK_81,
      id: 101,
      name: 'Highlands Coffee',
      address: '07 Công trường Lam Sơn, Quận 1',
      lat: 10.7768,
      lng: 106.7031,
      confidence: 0.98,
    };
    const branchB: PlaceCandidate = {
      ...LANDMARK_81,
      id: 102,
      name: 'Highlands Coffee',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      lat: 10.7949,
      lng: 106.7219,
      confidence: 0.97,
    };
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Highlands Coffee',
      normalized_query: 'highlands coffee',
      candidates: [branchA, branchB],
      resolved: true,
      best_match: branchA,
      cache_hit: false,
      needs_disambiguation: false,
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const { result } = renderHook(() =>
      useUnifiedSearch({ hasActiveRoute: false, onSelectPlace, onPlanRoute }),
    );

    await act(async () => {
      await result.current.submitQuery('Đường từ đây tới Highlands Coffee');
    });

    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(onSelectPlace).not.toHaveBeenCalled();
    expect(result.current.panel).toMatchObject({
      kind: 'suggestions',
      purpose: 'directions_destination',
      query: 'Highlands Coffee',
    });

    act(() => {
      result.current.selectCandidate(branchB);
    });
    expect(onSelectPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Highlands Coffee',
        address: '720A Điện Biên Phủ, Bình Thạnh',
      }),
      { emphasizeDirectionsFromHere: true },
    );
  });

  it('dispatches follow-up add-stop prompts to onAddStopToRoute when a route is active and shows guidance when no route exists', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [LANDMARK_81],
      resolved: true,
      best_match: LANDMARK_81,
      cache_hit: false,
      needs_disambiguation: false,
    });

    const onSelectPlace = vi.fn();
    const onPlanRoute = vi.fn();
    const onAddStopToRoute = vi.fn();

    const { result, rerender } = renderHook(
      ({ hasActiveRoute }: { hasActiveRoute: boolean }) =>
        useUnifiedSearch({
          hasActiveRoute,
          onSelectPlace,
          onPlanRoute,
          onAddStopToRoute,
        }),
      { initialProps: { hasActiveRoute: false } },
    );

    await act(async () => {
      await result.current.submitQuery('Ghé Landmark 81 nữa');
    });

    expect(onAddStopToRoute).not.toHaveBeenCalled();
    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(result.current.panel).toEqual({
      kind: 'no_active_route',
      rawInput: 'Ghé Landmark 81 nữa',
      suggestedPlaceQuery: 'Landmark 81',
    });

    await act(async () => {
      await result.current.choosePlaceSearchFromNoRoute();
    });
    expect(mockApi.searchPlaces).toHaveBeenCalledWith('Landmark 81', 5, expect.any(AbortSignal));
    expect(onSelectPlace).toHaveBeenCalledTimes(1);

    rerender({ hasActiveRoute: true });
    await act(async () => {
      await result.current.submitQuery('Ghé Landmark 81 nữa');
    });

    expect(onAddStopToRoute).toHaveBeenCalledWith('Ghé Landmark 81 nữa');
    expect(onPlanRoute).not.toHaveBeenCalled();
    expect(result.current.panel.kind).toBe('idle');
  });
});
