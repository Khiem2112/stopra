import { describe, expect, it } from 'vitest';
import type { GeocodeSearchResult, PlaceCandidate } from '../types/trip';
import {
  classifySearchIntent,
  extractCategoryNearLandmark,
  isConfidentSinglePlaceMatch,
} from './searchIntent';

function makeCandidate(overrides: Partial<PlaceCandidate> = {}): PlaceCandidate {
  return {
    id: 1,
    name: 'Landmark 81',
    category: 'landmark',
    address: '720A Điện Biên Phủ, Bình Thạnh',
    lat: 10.7949,
    lng: 106.7219,
    confidence: 0.98,
    distance_meters: null,
    source: 'postgis_direct',
    ...overrides,
  };
}

function makeGeocodeResult(overrides: Partial<GeocodeSearchResult> = {}): GeocodeSearchResult {
  const best = makeCandidate();
  return {
    query: 'Landmark 81',
    normalized_query: 'landmark 81',
    candidates: [best],
    resolved: true,
    best_match: best,
    cache_hit: false,
    needs_disambiguation: false,
    ...overrides,
  };
}

describe('classifySearchIntent', () => {
  it('classifies single place names and addresses as place_search even when a route is active', () => {
    expect(classifySearchIntent('Landmark 81')).toEqual({
      kind: 'place_search',
      query: 'Landmark 81',
      rawInput: 'Landmark 81',
    });

    expect(classifySearchIntent('Landmark 81.', { hasActiveRoute: true })).toEqual({
      kind: 'place_search',
      query: 'Landmark 81',
      rawInput: 'Landmark 81.',
    });

    expect(classifySearchIntent('120 Nguyễn Huệ, Q.1, TP.HCM')).toEqual({
      kind: 'place_search',
      query: '120 Nguyễn Huệ, Q.1, TP.HCM',
      rawInput: '120 Nguyễn Huệ, Q.1, TP.HCM',
    });

    expect(classifySearchIntent('Tìm Chợ Bến Thành')).toEqual({
      kind: 'place_search',
      query: 'Chợ Bến Thành',
      rawInput: 'Tìm Chợ Bến Thành',
    });

    // Place names containing "tư" or "Từ" must not falsely trigger the "từ ... đến" route rule.
    expect(classifySearchIntent('Ngã tư Đền Hùng')).toEqual({
      kind: 'place_search',
      query: 'Ngã tư Đền Hùng',
      rawInput: 'Ngã tư Đền Hùng',
    });
    expect(classifySearchIntent('Bệnh viện Từ Dũ')).toEqual({
      kind: 'place_search',
      query: 'Bệnh viện Từ Dũ',
      rawInput: 'Bệnh viện Từ Dũ',
    });
  });

  it('extracts category and landmark for nearby category queries while preserving accents', () => {
    expect(extractCategoryNearLandmark('Quán cà phê gần Nhà thờ Đức Bà.')).toEqual({
      category: 'Quán cà phê',
      landmark: 'Nhà thờ Đức Bà',
    });

    expect(classifySearchIntent('Quán cà phê gần Nhà thờ Đức Bà')).toEqual({
      kind: 'category_near_landmark',
      category: 'Quán cà phê',
      landmark: 'Nhà thờ Đức Bà',
      rawInput: 'Quán cà phê gần Nhà thờ Đức Bà',
    });

    expect(classifySearchIntent('Tìm cây xăng gần Hàng Xanh')).toEqual({
      kind: 'category_near_landmark',
      category: 'cây xăng',
      landmark: 'Hàng Xanh',
      rawInput: 'Tìm cây xăng gần Hàng Xanh',
    });

    expect(classifySearchIntent('nha thuoc quanh Cho Ben Thanh')).toEqual({
      kind: 'category_near_landmark',
      category: 'nha thuoc',
      landmark: 'Cho Ben Thanh',
      rawInput: 'nha thuoc quanh Cho Ben Thanh',
    });

    // Self-referential proximity without a named landmark must not invent a landmark named "đây".
    expect(extractCategoryNearLandmark('Quán cà phê gần đây')).toBeNull();
  });

  it('classifies origin-destination, multi-stop, and explicit direction prompts as route_plan', () => {
    const multiStop = 'Từ Chợ Bến Thành, ghé Nhà thờ Đức Bà rồi đến Landmark 81';
    expect(classifySearchIntent(multiStop)).toEqual({
      kind: 'route_plan',
      prompt: multiStop,
      rawInput: multiStop,
    });

    const withCategoryStop =
      'Đi từ Chợ Bến Thành, ghé quán cà phê gần Nhà thờ Đức Bà rồi về Landmark 81';
    expect(classifySearchIntent(withCategoryStop).kind).toBe('route_plan');

    const directions = 'Chỉ đường đến Chợ Bến Thành.';
    expect(classifySearchIntent(directions).kind).toBe('route_plan');

    const arrowRoute = 'Chợ Bến Thành -> Landmark 81';
    expect(classifySearchIntent(arrowRoute).kind).toBe('route_plan');
  });

  it('tags extension hints cleanly for TASK-18 and TASK-19 without altering TASK-17 routing', () => {
    const fromHere = classifySearchIntent('Chỉ đường từ đây đến Landmark 81');
    expect(fromHere).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'directions_from_here',
      destinationHint: 'Landmark 81',
    });

    expect(classifySearchIntent('đi từ đây đến Landmark 81')).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'directions_from_here',
      destinationHint: 'Landmark 81',
    });

    expect(classifySearchIntent('chỉ đường từ vị trí hiện tại đến 120 Nguyễn Huệ, Q.1')).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'directions_from_here',
      destinationHint: '120 Nguyễn Huệ, Q.1',
    });

    expect(classifySearchIntent('đường từ đây tới Chợ Bến Thành.')).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'directions_from_here',
      destinationHint: 'Chợ Bến Thành',
    });

    expect(classifySearchIntent('Chỉ đường đến Landmark 81 từ đây')).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'directions_from_here',
      destinationHint: 'Landmark 81',
    });

    // Multi-stop routes starting from current location must remain full route plans.
    const multiStopFromHere = classifySearchIntent(
      'Đi từ vị trí hiện tại qua Bitexco Financial Tower rồi đến Hồ Con Rùa',
    );
    expect(multiStopFromHere.kind).toBe('route_plan');
    if (multiStopFromHere.kind === 'route_plan') {
      expect(multiStopFromHere.extensionHint).toBeUndefined();
    }

    const addStop = classifySearchIntent('Ghé Landmark 81 trước khi đến Suối Tiên', {
      hasActiveRoute: true,
    });
    expect(addStop).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'add_stop_to_route',
    });

    expect(
      classifySearchIntent('Ghé Landmark 81 nữa', { hasActiveRoute: true }),
    ).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'add_stop_to_route',
    });

    expect(
      classifySearchIntent('Thêm Bảo tàng Chứng tích Chiến tranh sau Nhà thờ Đức Bà', {
        hasActiveRoute: true,
      }),
    ).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'add_stop_to_route',
    });

    expect(
      classifySearchIntent('Cho ghé thêm Landmark 81', { hasActiveRoute: true }),
    ).toMatchObject({
      kind: 'route_plan',
      extensionHint: 'add_stop_to_route',
    });

    // Full new-route prompts remain normal route_plan even while a route is active.
    const fullNewRoute = classifySearchIntent('Từ Chợ Bến Thành đến Suối Tiên', {
      hasActiveRoute: true,
    });
    expect(fullNewRoute).toEqual({
      kind: 'route_plan',
      prompt: 'Từ Chợ Bến Thành đến Suối Tiên',
      rawInput: 'Từ Chợ Bến Thành đến Suối Tiên',
    });

    // Follow-up add-stop phrasing without an active route returns guidance instead of error.
    expect(classifySearchIntent('Thêm điểm', { hasActiveRoute: false })).toEqual({
      kind: 'add_stop_without_route',
      prompt: 'Thêm điểm',
      rawInput: 'Thêm điểm',
    });

    expect(classifySearchIntent('Ghé Landmark 81 nữa', { hasActiveRoute: false })).toEqual({
      kind: 'add_stop_without_route',
      prompt: 'Ghé Landmark 81 nữa',
      rawInput: 'Ghé Landmark 81 nữa',
      suggestedPlaceQuery: 'Landmark 81',
    });
  });

  it('marks genuinely unclear prompts as ambiguous so the user can choose', () => {
    expect(classifySearchIntent('Đi Landmark 81')).toEqual({
      kind: 'ambiguous',
      rawInput: 'Đi Landmark 81',
      cleanedQuery: 'Landmark 81',
      reason: 'single_destination_action',
    });

    expect(classifySearchIntent('Chợ Bến Thành và Landmark 81')).toEqual({
      kind: 'ambiguous',
      rawInput: 'Chợ Bến Thành và Landmark 81',
      cleanedQuery: 'Chợ Bến Thành và Landmark 81',
      reason: 'multiple_segments',
    });

    expect(classifySearchIntent('Chiều nay đi chơi Quận 1')).toMatchObject({
      kind: 'ambiguous',
      reason: 'unclear_intent',
    });
  });
});

describe('isConfidentSinglePlaceMatch', () => {
  it('returns true for a single resolved match or a clear winner above runner-up', () => {
    expect(isConfidentSinglePlaceMatch(makeGeocodeResult())).toBe(true);

    const landmark = makeCandidate({ id: 1, name: 'Landmark 81', confidence: 0.98 });
    const skyview = makeCandidate({ id: 2, name: 'Landmark 81 Skyview', confidence: 0.84 });
    expect(
      isConfidentSinglePlaceMatch(
        makeGeocodeResult({ candidates: [landmark, skyview], best_match: landmark }),
      ),
    ).toBe(true);
  });

  it('returns false when backend flags disambiguation, result is unresolved, or duplicate branches compete', () => {
    expect(isConfidentSinglePlaceMatch(makeGeocodeResult({ needs_disambiguation: true }))).toBe(
      false,
    );
    expect(
      isConfidentSinglePlaceMatch(makeGeocodeResult({ resolved: false, best_match: null })),
    ).toBe(false);

    const branchA = makeCandidate({
      id: 10,
      name: 'Highlands Coffee',
      address: 'Nguyễn Huệ, Quận 1',
      lat: 10.7745,
      lng: 106.7035,
      confidence: 0.98,
    });
    const branchB = makeCandidate({
      id: 11,
      name: 'Highlands Coffee',
      address: 'Lê Lợi, Quận 1',
      lat: 10.7722,
      lng: 106.6981,
      confidence: 0.96,
    });
    expect(
      isConfidentSinglePlaceMatch(
        makeGeocodeResult({ candidates: [branchA, branchB], best_match: branchA }),
      ),
    ).toBe(false);
  });

  it('returns true when two OSM records represent the same nearby landmark', () => {
    const node = makeCandidate({ id: 1, name: 'Landmark 81', lat: 10.7949, lng: 106.7219, confidence: 1 });
    const way = makeCandidate({ id: 2, name: 'Landmark 81', lat: 10.7950, lng: 106.7220, confidence: 0.99 });
    expect(
      isConfidentSinglePlaceMatch(makeGeocodeResult({ candidates: [node, way], best_match: node })),
    ).toBe(true);
  });
});
