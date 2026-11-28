import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AddStopToRouteResponse,
  SelectedPlace,
  StopMarkerItem,
  TripPlanResponse,
} from './types/trip';

const mockApi = vi.hoisted(() => ({
  fetchBackendHealth: vi.fn(),
  planTripFromPrompt: vi.fn(),
  planTripFromStops: vi.fn(),
  addStopToRoute: vi.fn(),
  searchPlaces: vi.fn(),
  searchPlacesNearLandmark: vi.fn(),
}));

const mockSpeech = vi.hoisted(() => ({
  startListening: vi.fn(),
  stopListening: vi.fn(),
  cancelListening: vi.fn(),
}));

type MockMapProps = {
  markers: StopMarkerItem[];
  geometry: { type: 'LineString'; coordinates: [number, number][] } | null;
  routingMode: string | null;
  selectedPlace?: SelectedPlace | null;
  mapPickTarget: unknown;
  onMapPick: (lat: number, lng: number) => void;
  onCancelMapPick: () => void;
  onSelectMarker?: (stopId: string) => void;
  onInspectMapPlace?: (place: SelectedPlace) => void;
};

let latestMapProps: MockMapProps | null = null;

vi.mock('./services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/api')>();
  return {
    ...actual,
    fetchBackendHealth: mockApi.fetchBackendHealth,
    planTripFromPrompt: mockApi.planTripFromPrompt,
    planTripFromStops: mockApi.planTripFromStops,
    addStopToRoute: mockApi.addStopToRoute,
    searchPlaces: mockApi.searchPlaces,
    searchPlacesNearLandmark: mockApi.searchPlacesNearLandmark,
  };
});

vi.mock('./hooks/useSpeechPrompt', () => ({
  useSpeechPrompt: () => ({
    isSupported: true,
    status: 'idle' as const,
    error: null,
    useBrowserFallback: false,
    startListening: mockSpeech.startListening,
    stopListening: mockSpeech.stopListening,
    cancelListening: mockSpeech.cancelListening,
  }),
}));

vi.mock('./components/MapCanvas', () => ({
  MapCanvas: (props: MockMapProps) => {
    latestMapProps = props;
    return (
      <div
        data-testid="mock-map-canvas"
        data-marker-count={props.markers.length}
        data-has-geometry={props.geometry ? 'true' : 'false'}
        data-routing-mode={props.routingMode ?? ''}
        data-selected-place={props.selectedPlace?.name ?? ''}
        data-map-pick-active={props.mapPickTarget ? 'true' : 'false'}
      >
        <button
          type="button"
          onClick={() => {
            if (props.mapPickTarget) {
              props.onMapPick(10.779, 106.699);
              return;
            }
            props.onInspectMapPlace?.({
              id: 'feature-10',
              name: 'Bưu điện Trung tâm Sài Gòn',
              address: '02 Công xã Paris, Quận 1',
              category: 'Bưu điện',
              lat: 10.7799,
              lng: 106.7,
              origin: 'map_feature',
              isRecognized: true,
              source: 'map_feature',
            });
          }}
        >
          Tap Map POI
        </button>
        <button
          type="button"
          onClick={() => {
            if (props.mapPickTarget) {
              props.onMapPick(10.78123, 106.70543);
              return;
            }
            props.onInspectMapPlace?.({
              id: 'map-point-10.78123-106.70543',
              name: 'Vị trí đã chọn trên bản đồ',
              address: null,
              category: null,
              lat: 10.78123,
              lng: 106.70543,
              origin: 'map_point',
              isRecognized: false,
              source: 'map_pin',
            });
          }}
        >
          Tap Map Empty
        </button>
        {props.markers.map((marker) => (
          <button
            key={marker.id}
            type="button"
            onClick={() => props.onSelectMarker?.(marker.id)}
          >
            Marker {marker.label}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('./components/DayPlannerPage', () => ({
  DayPlannerPage: () => <main>Day Planner Mock</main>,
}));

vi.mock('./components/PublicSharedPage', () => ({
  PublicSharedPage: ({ token }: { token: string }) => <main>Shared Page {token}</main>,
}));

import { App } from './App';
import { ApiClientError } from './services/api';

const PLANNED_RESPONSE: TripPlanResponse = {
  status: 'planned',
  trip_id: 'trip-1',
  stops: [
    {
      id: 's1',
      label: 'Chợ Bến Thành',
      lat: 10.7725,
      lng: 106.698,
      order_index: 1,
      is_start: true,
      is_end: false,
      confidence: 0.98,
      source: 'postgis_direct',
      address: 'Lê Lợi, Quận 1',
    },
    {
      id: 's2',
      label: 'Landmark 81',
      lat: 10.7949,
      lng: 106.7219,
      order_index: 2,
      is_start: false,
      is_end: true,
      confidence: 0.95,
      source: 'postgis_direct',
      address: '720A Điện Biên Phủ, Bình Thạnh',
    },
  ],
  resolved_stops: [],
  unresolved_stops: [],
  total_distance_meters: 5200,
  total_duration_seconds: 960,
  geometry: {
    type: 'LineString',
    coordinates: [
      [106.698, 10.7725],
      [106.7219, 10.7949],
    ],
  },
  legs: [],
  routing_mode: 'osrm',
  warning: null,
  cache_hit: false,
  duration_ms: 140,
  stage_timings_ms: {},
  llm_provider: 'gemini',
  request_id: 'req-1',
  created_at: null,
};

beforeEach(() => {
  latestMapProps = null;
  window.history.pushState({}, '', '/');
  mockApi.fetchBackendHealth.mockResolvedValue({
    status: 'ok',
    service: 'stopra',
    environment: 'test',
    components: { postgres: 'ok', redis: 'ok', osrm: 'ok' },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Stopra map-first mobile layout (TASK-16)', () => {
  it('opens with a clean map-first screen without showing the stop sheet', () => {
    render(<App />);

    expect(screen.getByTestId('mock-map-canvas')).toBeDefined();
    expect(screen.getByRole('textbox', { name: 'Bạn muốn đi đâu?' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Tùy chọn' })).toBeDefined();
    expect(screen.queryByLabelText('Chi tiết lộ trình')).toBeNull();
    expect(screen.queryByLabelText('Thông tin địa điểm')).toBeNull();
  });

  it('shows compact route summary after planning, preserves route while inspecting places, and opens details on demand', async () => {
    mockApi.planTripFromPrompt.mockResolvedValueOnce({
      ...PLANNED_RESPONSE,
      routing_mode: 'fallback_haversine',
    });

    render(<App />);

    const input = screen.getByRole('textbox', { name: 'Bạn muốn đi đâu?' });
    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const summary = await screen.findByLabelText('Tóm tắt lộ trình');
    expect(summary.textContent).toContain('2 điểm dừng');
    expect(summary.textContent).toContain('5.2 km');
    expect(summary.textContent).toContain('16 phút');
    expect(summary.textContent).toContain('Tuyến dự phòng');
    expect(screen.queryByLabelText('Chi tiết lộ trình')).toBeNull();

    // Tapping a map POI opens PlaceCard and preserves the active route
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    expect(screen.getByRole('heading', { name: 'Bưu điện Trung tâm Sài Gòn' })).toBeDefined();
    expect(screen.getByText('02 Công xã Paris, Quận 1')).toBeDefined();
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-marker-count')).toBe('2');

    // Tapping an unrecognized point updates the card with coordinates
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map Empty' }));
    expect(screen.getByText('Vị trí chưa có tên trên bản đồ')).toBeDefined();
    expect(screen.getByText('10.78123, 106.70543')).toBeDefined();
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');

    // Tapping a route marker shows that stop's name and address
    fireEvent.click(screen.getByRole('button', { name: 'Marker Chợ Bến Thành' }));
    expect(screen.getByRole('heading', { name: 'Chợ Bến Thành' })).toBeDefined();
    expect(screen.getByText('Lê Lợi, Quận 1')).toBeDefined();

    // Closing the card clears temporary selection and brings back the route summary
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thẻ địa điểm' }));
    expect(screen.queryByLabelText('Thông tin địa điểm')).toBeNull();
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-selected-place')).toBe('');
    expect(screen.getByLabelText('Tóm tắt lộ trình')).toBeDefined();

    // Expanding route details shows full sheet and fallback banner, then collapses back
    fireEvent.click(screen.getByRole('button', { name: 'Xem chi tiết' }));
    expect(screen.getByLabelText('Chi tiết lộ trình')).toBeDefined();
    expect(screen.getByText('Chế độ dự phòng: Ước tính đường thẳng (Haversine)')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn chi tiết lộ trình' }));
    expect(screen.queryByLabelText('Chi tiết lộ trình')).toBeNull();
    expect(screen.getByLabelText('Tóm tắt lộ trình')).toBeDefined();
  });

  it('preserves map pin picking mode without opening the place card', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tìm điểm thủ công' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn điểm trên bản đồ' }));

    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-map-pick-active')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));

    expect(screen.queryByLabelText('Thông tin địa điểm')).toBeNull();
    expect(latestMapProps?.mapPickTarget).toBeNull();
    const manualList = screen.getByRole('list', { name: 'Danh sách điểm dừng thủ công' });
    expect(within(manualList).getByText(/Điểm trên bản đồ \(10\.7790, 106\.6990\)/)).toBeDefined();
  });

  it('surfaces disambiguation and errors immediately while preserving prompt for retry', async () => {
    mockApi.planTripFromPrompt
      .mockRejectedValueOnce(new ApiClientError('Mất kết nối', 'NETWORK_ERROR', 'req-err'))
      .mockResolvedValueOnce({
        ...PLANNED_RESPONSE,
        status: 'needs_disambiguation',
        stops: [],
        geometry: null,
        routing_mode: null,
        request_id: 'req-2',
        resolved_stops: [
          {
            id: 'r1',
            label: 'Chợ Bến Thành',
            lat: 10.7725,
            lng: 106.698,
            is_start: true,
            is_end: false,
            confidence: 0.99,
            source: 'postgis_direct',
            address: 'Quận 1',
          },
        ],
        unresolved_stops: [
          {
            stop_id: 'u1',
            original_query: 'Highlands Coffee',
            reason: 'ambiguous',
            message: 'Có nhiều chi nhánh Highlands Coffee.',
            is_start: false,
            is_end: true,
            candidates: [
              {
                id: 99,
                name: 'Highlands Coffee Nhà hát Thành phố',
                category: 'cafe',
                address: '7 Công trường Lam Sơn, Quận 1',
                lat: 10.7768,
                lng: 106.7031,
                confidence: 0.88,
                distance_meters: null,
                source: 'postgis_direct',
              },
            ],
          },
        ],
      });

    render(<App />);

    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });
    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Highlands Coffee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Không thể kết nối đến máy chủ lập lộ trình.');
    expect(input.value).toBe('Từ Chợ Bến Thành đến Highlands Coffee');

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));

    expect(
      await screen.findByText('Cần xác nhận địa điểm chính xác trước khi vẽ tuyến đường'),
    ).toBeDefined();
    expect(screen.getByText('Highlands Coffee Nhà hát Thành phố')).toBeDefined();
  });

  it('preserves /day and /shared routes', async () => {
    window.history.pushState({}, '', '/day');
    const { unmount } = render(<App />);
    expect(await screen.findByText('Day Planner Mock')).toBeDefined();
    unmount();

    window.history.pushState({}, '', '/shared/demo-token');
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Shared Page demo-token')).toBeDefined();
    });
  });
});

describe('Unified place and route search (TASK-17)', () => {
  it('opens PlaceCard for a confident single place via text and voice without calling route planning, while preserving active route', async () => {
    mockApi.planTripFromPrompt.mockResolvedValueOnce(PLANNED_RESPONSE);
    mockApi.searchPlaces.mockResolvedValue({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [
        {
          id: 81,
          name: 'Landmark 81',
          category: 'landmark',
          address: '720A Điện Biên Phủ, Bình Thạnh',
          lat: 10.7949,
          lng: 106.7219,
          confidence: 0.99,
          distance_meters: null,
          source: 'postgis_direct',
        },
      ],
      resolved: true,
      best_match: {
        id: 81,
        name: 'Landmark 81',
        category: 'landmark',
        address: '720A Điện Biên Phủ, Bình Thạnh',
        lat: 10.7949,
        lng: 106.7219,
        confidence: 0.99,
        distance_meters: null,
        source: 'postgis_direct',
      },
      cache_hit: false,
      needs_disambiguation: false,
    });

    render(<App />);

    // First plan an active route
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });
    fireEvent.change(input, {
      target: { value: 'Từ Chợ Bến Thành, ghé Nhà thờ Đức Bà rồi đến Landmark 81' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await screen.findByLabelText('Tóm tắt lộ trình');
    expect(mockApi.planTripFromPrompt).toHaveBeenCalledTimes(1);

    // Now search a single place via text while route is active
    fireEvent.change(input, { target: { value: 'Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(screen.getByText('720A Điện Biên Phủ, Bình Thạnh')).toBeDefined();
    expect(mockApi.planTripFromPrompt).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-marker-count')).toBe('2');

    // Close card and verify route summary returns
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thẻ địa điểm' }));
    expect(screen.getByLabelText('Tóm tắt lộ trình')).toBeDefined();

    // Same single place via voice transcript goes through the exact same place search branch
    mockSpeech.startListening.mockImplementationOnce((onTranscript: (text: string) => void) => {
      onTranscript('Landmark 81.');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Giọng nói' }));

    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(input.value).toBe('Landmark 81.');
    expect(mockApi.planTripFromPrompt).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');
  });

  it('shows PostGIS candidate list for ambiguous duplicate place names and category-near-landmark queries without calling route planning', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce({
      query: 'Highlands Coffee',
      normalized_query: 'highlands coffee',
      candidates: [
        {
          id: 101,
          name: 'Highlands Coffee',
          category: 'cafe',
          address: '07 Công trường Lam Sơn, Quận 1',
          lat: 10.7768,
          lng: 106.7031,
          confidence: 0.98,
          distance_meters: null,
          source: 'postgis_direct',
        },
        {
          id: 102,
          name: 'Highlands Coffee',
          category: 'cafe',
          address: '720A Điện Biên Phủ, Bình Thạnh',
          lat: 10.7949,
          lng: 106.7219,
          confidence: 0.97,
          distance_meters: null,
          source: 'postgis_direct',
        },
      ],
      resolved: true,
      best_match: {
        id: 101,
        name: 'Highlands Coffee',
        category: 'cafe',
        address: '07 Công trường Lam Sơn, Quận 1',
        lat: 10.7768,
        lng: 106.7031,
        confidence: 0.98,
        distance_meters: null,
        source: 'postgis_direct',
      },
      cache_hit: false,
      needs_disambiguation: false,
    });

    mockApi.searchPlacesNearLandmark.mockResolvedValueOnce({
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
      candidates: [
        {
          id: 201,
          name: 'Cà phê Bệt Công xã Paris',
          category: 'cafe',
          address: '02 Công xã Paris, Quận 1',
          lat: 10.7799,
          lng: 106.6995,
          confidence: 0.95,
          distance_meters: 60,
          source: 'postgis_category_nearby',
        },
      ],
      resolved: true,
      best_match: {
        id: 201,
        name: 'Cà phê Bệt Công xã Paris',
        category: 'cafe',
        address: '02 Công xã Paris, Quận 1',
        lat: 10.7799,
        lng: 106.6995,
        confidence: 0.95,
        distance_meters: 60,
        source: 'postgis_category_nearby',
      },
      radius_meters: 1000,
      cache_hit: false,
    });

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    // Duplicate place names show candidate list instead of auto-picking
    fireEvent.change(input, { target: { value: 'Highlands Coffee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const list = await screen.findByRole('list', { name: 'Gợi ý địa điểm' });
    expect(within(list).getByText('07 Công trường Lam Sơn, Quận 1')).toBeDefined();
    expect(within(list).getByText('720A Điện Biên Phủ, Bình Thạnh')).toBeDefined();
    expect(mockApi.planTripFromPrompt).not.toHaveBeenCalled();

    // Selecting a candidate opens PlaceCard
    fireEvent.click(within(list).getByText('720A Điện Biên Phủ, Bình Thạnh'));
    expect(screen.getByRole('heading', { name: 'Highlands Coffee' })).toBeDefined();
    expect(screen.getByText('720A Điện Biên Phủ, Bình Thạnh')).toBeDefined();

    // Category near landmark uses category + landmark geocode branch
    fireEvent.change(input, { target: { value: 'Quán cà phê gần Nhà thờ Đức Bà' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const nearbyList = await screen.findByRole('list', { name: 'Gợi ý địa điểm' });
    expect(within(nearbyList).getByText('Cà phê Bệt Công xã Paris')).toBeDefined();
    expect(screen.getByText('Địa điểm gần Nhà thờ Đức Bà')).toBeDefined();
    expect(mockApi.searchPlacesNearLandmark).toHaveBeenCalledWith(
      'Quán cà phê',
      'Nhà thờ Đức Bà',
      1000,
      5,
      expect.any(AbortSignal),
    );
    expect(mockApi.planTripFromPrompt).not.toHaveBeenCalled();
  });

  it('handles empty place search recovery, network error retry with preserved text, ambiguous chooser, and AI outage resilience', async () => {
    mockApi.searchPlaces
      .mockResolvedValueOnce({
        query: 'Địa điểm không có thật',
        normalized_query: 'dia diem khong co that',
        candidates: [],
        resolved: false,
        best_match: null,
        cache_hit: false,
        needs_disambiguation: false,
      })
      .mockRejectedValueOnce(new ApiClientError('Không thể kết nối', 'NETWORK_ERROR', null))
      .mockResolvedValueOnce({
        query: 'Landmark 81',
        normalized_query: 'landmark 81',
        candidates: [
          {
            id: 81,
            name: 'Landmark 81',
            category: 'landmark',
            address: '720A Điện Biên Phủ, Bình Thạnh',
            lat: 10.7949,
            lng: 106.7219,
            confidence: 0.99,
            distance_meters: null,
            source: 'postgis_direct',
          },
        ],
        resolved: true,
        best_match: {
          id: 81,
          name: 'Landmark 81',
          category: 'landmark',
          address: '720A Điện Biên Phủ, Bình Thạnh',
          lat: 10.7949,
          lng: 106.7219,
          confidence: 0.99,
          distance_meters: null,
          source: 'postgis_direct',
        },
        cache_hit: false,
        needs_disambiguation: false,
      });

    mockApi.planTripFromPrompt.mockRejectedValueOnce(
      new ApiClientError('AI tạm gián đoạn', 'LLM_UNAVAILABLE', 'req-ai-down'),
    );

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    // Empty search -> offers edit query and tap on map
    fireEvent.change(input, { target: { value: 'Địa điểm không có thật' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    expect(
      await screen.findByText(/Không tìm thấy địa điểm nào cho "Địa điểm không có thật"/),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Chạm trên bản đồ' }));
    expect(screen.getByText('Chạm vào một vị trí trên bản đồ để xem địa điểm.')).toBeDefined();

    // Tapping map opens PlaceCard and dismisses hint
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    expect(screen.getByRole('heading', { name: 'Bưu điện Trung tâm Sài Gòn' })).toBeDefined();
    expect(screen.queryByText('Chạm vào một vị trí trên bản đồ để xem địa điểm.')).toBeNull();

    // Ambiguous intent chooser lets user choose route plan; if AI is down, PostGIS search still works
    fireEvent.change(input, { target: { value: 'Đi Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    expect(await screen.findByText('Bạn muốn tìm địa điểm hay lập lộ trình?')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Lập lộ trình' }));
    expect(
      await screen.findByText('Bộ phân tích ngôn ngữ tạm thời không khả dụng.'),
    ).toBeDefined();

    // Even when AI is down, searching Landmark 81 hits PostGIS, shows retry on network error, and recovers on retry
    fireEvent.change(input, { target: { value: 'Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const searchError = await screen.findByRole('alert', { name: 'Lỗi tìm kiếm địa điểm' });
    expect(searchError.textContent).toContain('Không thể kết nối đến máy chủ tìm kiếm.');
    expect(input.value).toBe('Landmark 81');

    fireEvent.click(within(searchError).getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
  });
});

describe('Directions from current location (TASK-18)', () => {
  type GeoCallbacks = {
    success: PositionCallback;
    error: PositionErrorCallback | null;
  };

  let oneShotCalls: GeoCallbacks[];
  let watchCalls: GeoCallbacks[];
  let geolocationMock: Geolocation;

  function makeGeoPosition(lat: number, lng: number, accuracy = 15): GeolocationPosition {
    return {
      timestamp: Date.now(),
      coords: {
        latitude: lat,
        longitude: lng,
        accuracy,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
        toJSON: () => ({}),
      },
      toJSON: () => ({}),
    };
  }

  function makeGeoError(code: number): GeolocationPositionError {
    return {
      code,
      message: 'geo error',
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3,
    };
  }

  const LANDMARK_81_GEOCODE = {
    query: 'Landmark 81',
    normalized_query: 'landmark 81',
    candidates: [
      {
        id: 81,
        name: 'Landmark 81',
        category: 'landmark',
        address: '720A Điện Biên Phủ, Bình Thạnh',
        lat: 10.7949,
        lng: 106.7219,
        confidence: 0.99,
        distance_meters: null,
        source: 'postgis_direct' as const,
      },
    ],
    resolved: true,
    best_match: {
      id: 81,
      name: 'Landmark 81',
      category: 'landmark',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      lat: 10.7949,
      lng: 106.7219,
      confidence: 0.99,
      distance_meters: null,
      source: 'postgis_direct' as const,
    },
    cache_hit: false,
    needs_disambiguation: false,
  };

  beforeEach(() => {
    oneShotCalls = [];
    watchCalls = [];
    vi.stubGlobal('isSecureContext', true);
    geolocationMock = {
      getCurrentPosition: vi.fn((success, failure) => {
        oneShotCalls.push({ success, error: failure ?? null });
      }),
      watchPosition: vi.fn((success, failure) => {
        watchCalls.push({ success, error: failure ?? null });
        return watchCalls.length;
      }),
      clearWatch: vi.fn(),
    };
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: geolocationMock,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Criterion A: searching Landmark 81 does not invoke GPS; clicking directions button requests one-shot GPS and plans one explicit 2-stop route', async () => {
    mockApi.searchPlaces.mockResolvedValueOnce(LANDMARK_81_GEOCODE);
    mockApi.planTripFromStops.mockResolvedValueOnce({
      ...PLANNED_RESPONSE,
      stops: [
        {
          id: 'origin-gps',
          label: 'Vị trí hiện tại (GPS)',
          lat: 10.775,
          lng: 106.701,
          order_index: 1,
          is_start: true,
          is_end: false,
          confidence: 1,
          source: 'gps',
          address: null,
        },
        {
          id: 'search-81',
          label: 'Landmark 81',
          lat: 10.7949,
          lng: 106.7219,
          order_index: 2,
          is_start: false,
          is_end: true,
          confidence: 0.99,
          source: 'postgis_direct',
          address: '720A Điện Biên Phủ, Bình Thạnh',
        },
      ],
    });

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    fireEvent.change(input, { target: { value: 'Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(geolocationMock.getCurrentPosition).not.toHaveBeenCalled();
    expect(geolocationMock.watchPosition).not.toHaveBeenCalled();

    const directionsBtn = screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' });
    expect(directionsBtn.getAttribute('data-emphasized')).toBe('false');
    fireEvent.click(directionsBtn);

    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Đang lấy vị trí GPS hiện tại...')).toBeDefined();

    oneShotCalls[0].success(makeGeoPosition(10.775, 106.701));

    const summary = await screen.findByLabelText('Tóm tắt lộ trình');
    expect(summary.textContent).toContain('2 điểm dừng');
    expect(mockApi.planTripFromPrompt).not.toHaveBeenCalled();
    expect(mockApi.planTripFromStops).toHaveBeenCalledTimes(1);
    expect(mockApi.planTripFromStops).toHaveBeenCalledWith(
      expect.objectContaining({
        pin_end: true,
        return_to_start: false,
        stops: [
          expect.objectContaining({
            lat: 10.775,
            lng: 106.701,
            is_start: true,
            is_end: false,
            source: 'gps',
          }),
          expect.objectContaining({
            label: 'Landmark 81',
            lat: 10.7949,
            lng: 106.7219,
            is_start: false,
            is_end: true,
            source: 'postgis_direct',
          }),
        ],
      }),
      expect.any(AbortSignal),
    );
  });

  it('Criterion B: handles "Chỉ đường từ đây đến Landmark 81" via text/voice, disambiguates ambiguous destination, and recovers from GPS denial via map-picked origin', async () => {
    const highlandsCandidates = [
      {
        id: 101,
        name: 'Highlands Coffee',
        category: 'cafe',
        address: '07 Công trường Lam Sơn, Quận 1',
        lat: 10.7768,
        lng: 106.7031,
        confidence: 0.98,
        distance_meters: null,
        source: 'postgis_direct' as const,
      },
      {
        id: 102,
        name: 'Highlands Coffee',
        category: 'cafe',
        address: '720A Điện Biên Phủ, Bình Thạnh',
        lat: 10.7949,
        lng: 106.7219,
        confidence: 0.97,
        distance_meters: null,
        source: 'postgis_direct' as const,
      },
    ];

    mockApi.searchPlaces
      .mockResolvedValueOnce({
        query: 'Highlands Coffee',
        normalized_query: 'highlands coffee',
        candidates: highlandsCandidates,
        resolved: true,
        best_match: highlandsCandidates[0],
        cache_hit: false,
        needs_disambiguation: false,
      })
      .mockResolvedValueOnce(LANDMARK_81_GEOCODE);

    mockApi.planTripFromStops.mockResolvedValueOnce({
      ...PLANNED_RESPONSE,
      routing_mode: 'fallback_haversine',
    });

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    // Ambiguous destination prompts candidate choice before opening PlaceCard.
    fireEvent.change(input, { target: { value: 'Chỉ đường từ đây đến Highlands Coffee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    expect(await screen.findByText('Chọn điểm đích cho "Highlands Coffee"')).toBeDefined();
    expect(geolocationMock.getCurrentPosition).not.toHaveBeenCalled();
    expect(mockApi.planTripFromPrompt).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('720A Điện Biên Phủ, Bình Thạnh'));
    expect(screen.getByRole('heading', { name: 'Highlands Coffee' })).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }).getAttribute('data-emphasized'),
    ).toBe('true');

    // Voice prompt "Chỉ đường từ đây đến Landmark 81" resolves destination and emphasizes CTA without calling GPS.
    mockSpeech.startListening.mockImplementationOnce((onTranscript: (text: string) => void) => {
      onTranscript('Chỉ đường từ đây đến Landmark 81.');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Giọng nói' }));

    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(geolocationMock.getCurrentPosition).not.toHaveBeenCalled();
    const emphasizedBtn = screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' });
    expect(emphasizedBtn.getAttribute('data-emphasized')).toBe('true');

    // Trigger GPS and simulate permission denial; destination must remain intact with recovery actions.
    fireEvent.click(emphasizedBtn);
    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
    oneShotCalls[0].error?.(makeGeoError(1));

    const gpsAlert = await screen.findByRole('alert', { name: 'Lỗi định vị GPS' });
    expect(gpsAlert.textContent).toContain('chưa cấp quyền GPS');
    expect(screen.getByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Thử lại GPS' })).toBeDefined();

    // Pick origin on map; cancelling keeps destination; picking on map plans explicit route with Haversine fallback intact.
    fireEvent.click(screen.getByRole('button', { name: 'Chọn điểm xuất phát trên bản đồ' }));
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-map-pick-active')).toBe('true');
    expect(screen.queryByLabelText('Thông tin địa điểm')).toBeNull();

    // Tapping map while picking origin must not replace destination PlaceCard; it plans the explicit route directly.
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));

    const summary = await screen.findByLabelText('Tóm tắt lộ trình');
    expect(summary.textContent).toContain('Tuyến dự phòng');
    expect(mockApi.planTripFromStops).toHaveBeenCalledTimes(1);
    expect(mockApi.planTripFromStops).toHaveBeenCalledWith(
      expect.objectContaining({
        pin_end: true,
        stops: [
          expect.objectContaining({
            lat: 10.779,
            lng: 106.699,
            is_start: true,
            is_end: false,
            source: 'map_pin',
          }),
          expect.objectContaining({
            label: 'Landmark 81',
            lat: 10.7949,
            lng: 106.7219,
            is_start: false,
            is_end: true,
          }),
        ],
      }),
      expect.any(AbortSignal),
    );
  });

  it('Criterion C: inspecting places never requests GPS, movement after planning never replans, and late callbacks after cancel or destination change are ignored', async () => {
    mockApi.planTripFromStops.mockResolvedValueOnce(PLANNED_RESPONSE);

    render(<App />);

    // Tapping map POI opens PlaceCard without requesting GPS.
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    expect(screen.getByRole('heading', { name: 'Bưu điện Trung tâm Sài Gòn' })).toBeDefined();
    expect(geolocationMock.getCurrentPosition).not.toHaveBeenCalled();

    // Start one-shot GPS, then cancel before browser responds; late callback must be ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }));
    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    oneShotCalls[0].success(makeGeoPosition(10.77, 106.7));
    expect(mockApi.planTripFromStops).not.toHaveBeenCalled();

    // Start one-shot GPS on POI A, then switch destination to Empty Point B; late callback for A must be ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }));
    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map Empty' }));
    expect(screen.getByRole('heading', { name: 'Vị trí đã chọn trên bản đồ' })).toBeDefined();

    oneShotCalls[1].success(makeGeoPosition(10.77, 106.7));
    await waitFor(() => {
      expect(mockApi.planTripFromStops).not.toHaveBeenCalled();
    });

    // Now request directions for the new destination B and let it succeed.
    fireEvent.click(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }));
    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(3);
    oneShotCalls[2].success(makeGeoPosition(10.775, 106.701));

    expect(await screen.findByLabelText('Tóm tắt lộ trình')).toBeDefined();
    expect(mockApi.planTripFromStops).toHaveBeenCalledTimes(1);
    expect(mockApi.planTripFromStops).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stops: [
          expect.objectContaining({ lat: 10.775, lng: 106.701, is_start: true }),
          expect.objectContaining({ lat: 10.78123, lng: 106.70543, is_end: true }),
        ],
      }),
      expect.any(AbortSignal),
    );

    // Enable live GPS tracking and emit moving coordinates; route must never replan automatically.
    fireEvent.click(screen.getByRole('button', { name: 'Tùy chọn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Theo dõi GPS' }));
    expect(geolocationMock.watchPosition).toHaveBeenCalledTimes(1);

    watchCalls[0].success(makeGeoPosition(10.776, 106.702));
    watchCalls[0].success(makeGeoPosition(10.777, 106.703));
    watchCalls[0].success(makeGeoPosition(10.778, 106.704));

    expect(mockApi.planTripFromStops).toHaveBeenCalledTimes(1);
    expect(mockApi.planTripFromPrompt).not.toHaveBeenCalled();
  });

  it('supports retrying GPS after timeout, cancelling map-pick origin without losing destination, and hides directions action for invalid coordinates', async () => {
    mockApi.planTripFromStops.mockResolvedValueOnce(PLANNED_RESPONSE);

    render(<App />);

    // Open a valid map POI, fail GPS with timeout, cancel map pick to verify destination is kept, then retry GPS successfully.
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }));
    oneShotCalls[0].error?.(makeGeoError(3));

    const timeoutAlert = await screen.findByRole('alert', { name: 'Lỗi định vị GPS' });
    expect(timeoutAlert.textContent).toContain('Hết thời gian chờ');

    fireEvent.click(screen.getByRole('button', { name: 'Chọn điểm xuất phát trên bản đồ' }));
    expect(latestMapProps?.mapPickTarget).toMatchObject({ kind: 'directions_origin' });

    // Cancel map pick restores PlaceCard with preserved destination and recovery options.
    latestMapProps?.onCancelMapPick();
    expect(await screen.findByRole('heading', { name: 'Bưu điện Trung tâm Sài Gòn' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại GPS' }));
    expect(geolocationMock.getCurrentPosition).toHaveBeenCalledTimes(2);
    oneShotCalls[1].success(makeGeoPosition(10.772, 106.698));

    expect(await screen.findByLabelText('Tóm tắt lộ trình')).toBeDefined();
    expect(mockApi.planTripFromStops).toHaveBeenCalledTimes(1);

    // Selecting a place with invalid coordinates must not expose the directions button.
    latestMapProps?.onInspectMapPlace?.({
      id: 'invalid-place',
      name: 'Địa điểm thiếu tọa độ',
      address: null,
      category: null,
      lat: Number.NaN,
      lng: 106.7,
      origin: 'map_point',
      isRecognized: false,
      source: null,
    });
    expect(await screen.findByRole('heading', { name: 'Địa điểm thiếu tọa độ' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' })).toBeNull();
  });
});

describe('Add stop to active route via chat, voice, and PlaceCard (TASK-19)', () => {
  const BEN_THANH_TO_SUOI_TIEN: TripPlanResponse = {
    ...PLANNED_RESPONSE,
    trip_id: 'saved-trip-bt-st',
    stops: [
      {
        id: 'stop-ben-thanh',
        label: 'Chợ Bến Thành',
        lat: 10.7725,
        lng: 106.698,
        order_index: 1,
        is_start: true,
        is_end: false,
        confidence: 0.99,
        source: 'postgis_direct',
        address: 'Lê Lợi, Quận 1',
      },
      {
        id: 'stop-suoi-tien',
        label: 'Suối Tiên',
        lat: 10.8657,
        lng: 106.8031,
        order_index: 2,
        is_start: false,
        is_end: true,
        confidence: 0.97,
        source: 'postgis_direct',
        address: '120 Xa lộ Hà Nội, Thủ Đức',
      },
    ],
    total_distance_meters: 18200,
    total_duration_seconds: 2100,
  };

  const LANDMARK_81_CANDIDATE = {
    id: 81,
    name: 'Landmark 81',
    category: 'landmark',
    address: '720A Điện Biên Phủ, Bình Thạnh',
    lat: 10.7949,
    lng: 106.7219,
    confidence: 0.99,
    distance_meters: null,
    source: 'postgis_direct' as const,
  };

  const THREE_STOP_ADDED_RESPONSE: AddStopToRouteResponse = {
    status: 'planned',
    stops: [
      BEN_THANH_TO_SUOI_TIEN.stops[0],
      {
        id: 'place-81',
        label: 'Landmark 81',
        lat: 10.7949,
        lng: 106.7219,
        order_index: 2,
        is_start: false,
        is_end: false,
        confidence: 0.99,
        source: 'postgis_direct',
        address: '720A Điện Biên Phủ, Bình Thạnh',
      },
      {
        ...BEN_THANH_TO_SUOI_TIEN.stops[1],
        order_index: 3,
      },
    ],
    total_distance_meters: 21400,
    total_duration_seconds: 2580,
    geometry: {
      type: 'LineString' as const,
      coordinates: [
        [106.698, 10.7725],
        [106.7219, 10.7949],
        [106.8031, 10.8657],
      ] as [number, number][],
    },
    legs: [
      {
        from_stop_id: 'stop-ben-thanh',
        to_stop_id: 'place-81',
        distance_meters: 5200,
        duration_seconds: 780,
      },
      {
        from_stop_id: 'place-81',
        to_stop_id: 'stop-suoi-tien',
        distance_meters: 16200,
        duration_seconds: 1800,
      },
    ],
    routing_mode: 'osrm' as const,
    warning: null,
    cache_hit: false,
    duration_ms: 95,
    stage_timings_ms: { llm_parse: 30, geocode: 15, routing: 50 },
    llm_provider: 'gemini',
    request_id: 'req-add-1',
    inserted_index: 1,
    added_stop_id: 'place-81',
    resolved_new_stop: null,
    unresolved_stop: null,
    placement_clarification: null,
  };

  it('Criterion A & TASK-18 integration: adds stop via chat and voice onto an active route including a GPS-created route', async () => {
    const oneShotCallbacks: PositionCallback[] = [];
    vi.stubGlobal('isSecureContext', true);
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((success: PositionCallback) => {
          oneShotCallbacks.push(success);
        }),
        watchPosition: vi.fn(),
        clearWatch: vi.fn(),
      },
    });

    try {
      mockApi.searchPlaces.mockResolvedValueOnce({
        query: 'Suối Tiên',
        normalized_query: 'suoi tien',
        candidates: [
          {
            id: 55,
            name: 'Suối Tiên',
            category: 'attraction',
            address: '120 Xa lộ Hà Nội, Thủ Đức',
            lat: 10.8657,
            lng: 106.8031,
            confidence: 0.99,
            distance_meters: null,
            source: 'postgis_direct',
          },
        ],
        resolved: true,
        best_match: {
          id: 55,
          name: 'Suối Tiên',
          category: 'attraction',
          address: '120 Xa lộ Hà Nội, Thủ Đức',
          lat: 10.8657,
          lng: 106.8031,
          confidence: 0.99,
          distance_meters: null,
          source: 'postgis_direct',
        },
        cache_hit: false,
        needs_disambiguation: false,
      });

      const gpsTwoStopRoute: TripPlanResponse = {
        ...BEN_THANH_TO_SUOI_TIEN,
        stops: [
          {
            id: 'origin-gps',
            label: 'Vị trí hiện tại (GPS)',
            lat: 10.775,
            lng: 106.701,
            order_index: 1,
            is_start: true,
            is_end: false,
            confidence: 1,
            source: 'gps',
            address: null,
          },
          BEN_THANH_TO_SUOI_TIEN.stops[1],
        ],
      };

      mockApi.planTripFromStops.mockResolvedValueOnce(gpsTwoStopRoute);
      mockApi.addStopToRoute
        .mockResolvedValueOnce({
          ...THREE_STOP_ADDED_RESPONSE,
          stops: [
            gpsTwoStopRoute.stops[0],
            THREE_STOP_ADDED_RESPONSE.stops[1],
            THREE_STOP_ADDED_RESPONSE.stops[2],
          ],
        })
        .mockResolvedValueOnce({
          ...THREE_STOP_ADDED_RESPONSE,
          stops: [
            gpsTwoStopRoute.stops[0],
            THREE_STOP_ADDED_RESPONSE.stops[1],
            {
              id: 'place-nd',
              label: 'Nhà thờ Đức Bà',
              lat: 10.7798,
              lng: 106.699,
              order_index: 3,
              is_start: false,
              is_end: false,
              confidence: 0.99,
              source: 'postgis_direct',
              address: '01 Công xã Paris, Quận 1',
            },
            {
              ...BEN_THANH_TO_SUOI_TIEN.stops[1],
              order_index: 4,
            },
          ],
          total_distance_meters: 24500,
          total_duration_seconds: 2940,
          inserted_index: 2,
          added_stop_id: 'place-nd',
        });

      render(<App />);
      const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

      // Start from TASK-18 directions from current GPS location to Suối Tiên.
      fireEvent.change(input, { target: { value: 'Suối Tiên' } });
      fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
      expect(await screen.findByRole('heading', { name: 'Suối Tiên' })).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' }));
      oneShotCallbacks[0]({
        timestamp: Date.now(),
        coords: {
          latitude: 10.775,
          longitude: 106.701,
          accuracy: 12,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        toJSON: () => ({}),
      });
      expect(await screen.findByLabelText('Tóm tắt lộ trình')).toBeDefined();

      // Follow-up text prompt inserts Landmark 81 before Suối Tiên.
      fireEvent.change(input, { target: { value: 'Ghé Landmark 81 trước khi đến Suối Tiên' } });
      fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

      await waitFor(() => {
        expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('3 điểm dừng');
      });
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('21.4 km');
      expect(mockApi.addStopToRoute).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'Ghé Landmark 81 trước khi đến Suối Tiên',
          current_stops: [
            expect.objectContaining({ id: 'origin-gps', lat: 10.775, lng: 106.701 }),
            expect.objectContaining({ id: 'stop-suoi-tien', lat: 10.8657, lng: 106.8031 }),
          ],
        }),
        expect.any(AbortSignal),
      );

      // Voice follow-up prompt adds another stop using the latest 3-stop context.
      mockSpeech.startListening.mockImplementationOnce((onTranscript: (text: string) => void) => {
        onTranscript('Ghé Nhà thờ Đức Bà nữa.');
      });
      fireEvent.click(screen.getByRole('button', { name: 'Giọng nói' }));

      await waitFor(() => {
        expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('4 điểm dừng');
      });
      expect(mockApi.addStopToRoute).toHaveBeenLastCalledWith(
        expect.objectContaining({
          prompt: 'Ghé Nhà thờ Đức Bà nữa.',
          current_stops: expect.arrayContaining([
            expect.objectContaining({ id: 'origin-gps' }),
            expect.objectContaining({ id: 'place-81' }),
            expect.objectContaining({ id: 'stop-suoi-tien' }),
          ]),
        }),
        expect.any(AbortSignal),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Criterion B: clarifies ambiguous or conflicting placement while keeping active route, then inserts at chosen slot', async () => {
    mockApi.planTripFromPrompt.mockResolvedValueOnce(BEN_THANH_TO_SUOI_TIEN);
    mockApi.addStopToRoute
      .mockResolvedValueOnce({
        status: 'needs_placement_clarification',
        stops: [],
        total_distance_meters: 0,
        total_duration_seconds: 0,
        geometry: null,
        legs: [],
        routing_mode: null,
        warning: 'Không thể chèn trước điểm xuất phát.',
        cache_hit: false,
        duration_ms: 40,
        stage_timings_ms: {},
        llm_provider: 'gemini',
        request_id: 'req-clarify',
        inserted_index: null,
        added_stop_id: null,
        resolved_new_stop: {
          id: 'place-81',
          label: 'Landmark 81',
          lat: 10.7949,
          lng: 106.7219,
          is_start: false,
          is_end: false,
          confidence: 0.99,
          source: 'postgis_direct',
          address: '720A Điện Biên Phủ, Bình Thạnh',
        },
        unresolved_stop: null,
        placement_clarification: {
          reason: 'reference_conflict_start',
          reference_query: 'Chợ Bến Thành',
          requested_position: 'before_stop',
          message: 'Không thể chèn trước điểm xuất phát Chợ Bến Thành.',
          matched_stop_ids: ['stop-ben-thanh'],
          options: [{ insert_index: 1, label: 'Sau Chợ Bến Thành · Trước Suối Tiên' }],
        },
      })
      .mockResolvedValueOnce(THREE_STOP_ADDED_RESPONSE);

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });
    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Suối Tiên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await screen.findByLabelText('Tóm tắt lộ trình');

    fireEvent.change(input, { target: { value: 'Ghé Landmark 81 trước Chợ Bến Thành' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    const clarifySection = await screen.findByLabelText('Cần làm rõ vị trí chèn điểm dừng');
    expect(clarifySection.textContent).toContain('Không thể chèn trước điểm xuất phát');
    // Active route stays rendered while clarifying.
    expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('2 điểm dừng');
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');

    // Picking a valid placement option sends resolved coordinates + insert_index without re-calling LLM.
    fireEvent.click(screen.getByText('Sau Chợ Bến Thành · Trước Suối Tiên'));

    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('3 điểm dừng');
    });
    expect(mockApi.addStopToRoute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        insert_index: 1,
        new_stop: expect.objectContaining({
          id: 'place-81',
          lat: 10.7949,
          lng: 106.7219,
        }),
      }),
      expect.any(AbortSignal),
    );
  });

  it('Criterion C: handles ambiguous/not-found new stop via candidate or map pin and ignores stale responses after route switch', async () => {
    let resolveStaleAddStop!: (value: AddStopToRouteResponse) => void;
    const staleAddStopPromise = new Promise<AddStopToRouteResponse>((resolve) => {
      resolveStaleAddStop = resolve;
    });

    const OTHER_ROUTE: TripPlanResponse = {
      ...PLANNED_RESPONSE,
      trip_id: 'route-b',
      stops: [
        {
          id: 'dinh-dl',
          label: 'Dinh Độc Lập',
          lat: 10.7769,
          lng: 106.6953,
          order_index: 1,
          is_start: true,
          is_end: false,
          confidence: 0.99,
          source: 'postgis_direct',
          address: 'Quận 1',
        },
        {
          id: 'bitexco',
          label: 'Bitexco Financial Tower',
          lat: 10.7717,
          lng: 106.7044,
          order_index: 2,
          is_start: false,
          is_end: true,
          confidence: 0.98,
          source: 'postgis_direct',
          address: 'Quận 1',
        },
      ],
      total_distance_meters: 1900,
      total_duration_seconds: 420,
    };

    mockApi.planTripFromPrompt
      .mockResolvedValueOnce(BEN_THANH_TO_SUOI_TIEN)
      .mockResolvedValueOnce(OTHER_ROUTE);

    mockApi.addStopToRoute
      .mockResolvedValueOnce({
        status: 'needs_disambiguation',
        stops: [],
        total_distance_meters: 0,
        total_duration_seconds: 0,
        geometry: null,
        legs: [],
        routing_mode: null,
        warning: 'Có nhiều địa điểm trùng tên.',
        cache_hit: false,
        duration_ms: 50,
        stage_timings_ms: {},
        llm_provider: 'gemini',
        request_id: 'req-disambig',
        inserted_index: 1,
        added_stop_id: null,
        resolved_new_stop: null,
        unresolved_stop: {
          stop_id: 'stop-added',
          original_query: 'Highlands Coffee',
          reason: 'ambiguous',
          message: 'Có nhiều chi nhánh Highlands Coffee.',
          is_start: false,
          is_end: false,
          candidates: [
            {
              id: 201,
              name: 'Highlands Coffee Nguyễn Huệ',
              category: 'cafe',
              address: 'Nguyễn Huệ, Quận 1',
              lat: 10.7745,
              lng: 106.7035,
              confidence: 0.95,
              distance_meters: null,
              source: 'postgis_direct',
            },
          ],
        },
        placement_clarification: null,
      })
      .mockResolvedValueOnce(THREE_STOP_ADDED_RESPONSE)
      .mockReturnValueOnce(staleAddStopPromise);

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Suối Tiên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await screen.findByLabelText('Tóm tắt lộ trình');

    // Ambiguous new stop preserves active route and allows picking a pin on the map.
    fireEvent.change(input, { target: { value: 'Ghé Highlands Coffee nữa' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    expect(await screen.findByLabelText('Cần xác nhận điểm dừng mới')).toBeDefined();
    expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('2 điểm dừng');
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Chọn ghim trên bản đồ' }));
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-map-pick-active')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('3 điểm dừng');
    });

    // Now start an add-stop request that stays pending while user switches to a completely new route.
    fireEvent.change(input, { target: { value: 'Ghé Landmark 81 nữa' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    expect(await screen.findByLabelText('Đang thêm điểm vào lộ trình')).toBeDefined();

    fireEvent.change(input, { target: { value: 'Từ Dinh Độc Lập đến Bitexco' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('1.9 km');
    });

    // Late stale response from the previous route resolves now and must NOT replace the new route.
    resolveStaleAddStop(THREE_STOP_ADDED_RESPONSE);
    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('1.9 km');
    });
    expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('2 điểm dừng');
    expect(screen.getByRole('button', { name: 'Marker Dinh Độc Lập' })).toBeDefined();
  });

  it('Criterion D: single place search keeps active route, PlaceCard "Thêm vào lộ trình" works during AI outage, and adds to manual list when no route exists', async () => {
    mockApi.searchPlaces.mockResolvedValue({
      query: 'Landmark 81',
      normalized_query: 'landmark 81',
      candidates: [LANDMARK_81_CANDIDATE],
      resolved: true,
      best_match: LANDMARK_81_CANDIDATE,
      cache_hit: false,
      needs_disambiguation: false,
    });
    mockApi.planTripFromPrompt.mockResolvedValueOnce(BEN_THANH_TO_SUOI_TIEN);
    mockApi.addStopToRoute
      .mockRejectedValueOnce(new ApiClientError('AI tạm gián đoạn', 'LLM_UNAVAILABLE', 'req-ai-503'))
      .mockResolvedValueOnce(THREE_STOP_ADDED_RESPONSE);

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    // Without an active route, saying "Thêm điểm" guides the user to pick stops for a new trip.
    fireEvent.change(input, { target: { value: 'Thêm điểm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    expect(await screen.findByLabelText('Hướng dẫn tạo lộ trình mới')).toBeDefined();

    // Without an active route, searching Landmark 81 and clicking "Thêm vào lộ trình" adds to manual list.
    fireEvent.change(input, { target: { value: 'Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào lộ trình' }));
    const manualList = await screen.findByRole('list', { name: 'Danh sách điểm dừng thủ công' });
    expect(within(manualList).getByText('Landmark 81')).toBeDefined();

    // Now plan an active route, trigger AI outage on chat add-stop -> prompt & route are preserved.
    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Suối Tiên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await screen.findByLabelText('Tóm tắt lộ trình');

    fireEvent.change(input, { target: { value: 'Ghé Landmark 81 nữa' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    const aiAlert = await screen.findByRole('alert', { name: 'Lỗi thêm điểm vào lộ trình' });
    expect(aiAlert.textContent).toContain('Bộ phân tích ngôn ngữ tạm thời không khả dụng.');
    expect(input.value).toBe('Ghé Landmark 81 nữa');
    expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('2 điểm dừng');

    // Even when AI failed, searching "Landmark 81" opens PlaceCard keeping the route and "Thêm vào lộ trình" uses exact coords.
    fireEvent.change(input, { target: { value: 'Landmark 81' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(screen.getByTestId('mock-map-canvas').getAttribute('data-has-geometry')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào lộ trình' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('3 điểm dừng');
    });
    expect(mockApi.addStopToRoute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        new_stop: expect.objectContaining({
          label: 'Landmark 81',
          lat: 10.7949,
          lng: 106.7219,
        }),
      }),
      expect.any(AbortSignal),
    );
  });

  it('Criterion E: enforces 15-stop limit before calling API, prevents duplicate in-flight submissions, and shows fallback Haversine label', async () => {
    const fifteenStopsRoute: TripPlanResponse = {
      ...BEN_THANH_TO_SUOI_TIEN,
      stops: Array.from({ length: 15 }, (_, index) => ({
        id: `stop-${index + 1}`,
        label: `Điểm ${index + 1}`,
        lat: 10.77 + index * 0.002,
        lng: 106.69 + index * 0.002,
        order_index: index + 1,
        is_start: index === 0,
        is_end: index === 14,
        confidence: 0.99,
        source: 'postgis_direct',
        address: null,
      })),
    };

    let resolveInFlight!: (value: AddStopToRouteResponse) => void;
    const inFlightPromise = new Promise<AddStopToRouteResponse>((resolve) => {
      resolveInFlight = resolve;
    });

    mockApi.planTripFromPrompt
      .mockResolvedValueOnce(fifteenStopsRoute)
      .mockResolvedValueOnce(BEN_THANH_TO_SUOI_TIEN);
    mockApi.addStopToRoute.mockReturnValueOnce(inFlightPromise);

    render(<App />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Bạn muốn đi đâu?' });

    // Plan a 15-stop route and verify adding another stop is blocked before API call.
    fireEvent.change(input, { target: { value: 'Từ Điểm 1 đến Điểm 15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await screen.findByLabelText('Tóm tắt lộ trình');

    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào lộ trình' }));
    const limitAlert = await screen.findByRole('alert', { name: 'Giới hạn điểm dừng' });
    expect(limitAlert.textContent).toContain('15 điểm dừng');
    expect(mockApi.addStopToRoute).not.toHaveBeenCalled();

    // Switch to a 2-stop route and verify double-clicking "Thêm vào lộ trình" only sends one request,
    // and OSRM fallback response renders the fallback estimate label cleanly.
    fireEvent.change(input, { target: { value: 'Từ Chợ Bến Thành đến Suối Tiên' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Tóm tắt lộ trình').textContent).toContain('2 điểm dừng');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Tap Map POI' }));
    const addBtn = screen.getByRole('button', { name: 'Thêm vào lộ trình' });
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);
    expect(mockApi.addStopToRoute).toHaveBeenCalledTimes(1);

    resolveInFlight({
      ...THREE_STOP_ADDED_RESPONSE,
      routing_mode: 'fallback_haversine',
      warning: 'OSRM unavailable. Showing estimated straight-line fallback.',
    });

    await waitFor(() => {
      const summary = screen.getByLabelText('Tóm tắt lộ trình');
      expect(summary.textContent).toContain('3 điểm dừng');
      expect(summary.textContent).toContain('Tuyến dự phòng');
    });
  });
});

