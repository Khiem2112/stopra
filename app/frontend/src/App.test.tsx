import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelectedPlace, StopMarkerItem, TripPlanResponse } from './types/trip';

const mockApi = vi.hoisted(() => ({
  fetchBackendHealth: vi.fn(),
  planTripFromPrompt: vi.fn(),
  planTripFromStops: vi.fn(),
  searchPlaces: vi.fn(),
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
    searchPlaces: mockApi.searchPlaces,
  };
});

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
