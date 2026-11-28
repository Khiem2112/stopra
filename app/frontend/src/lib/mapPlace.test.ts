import { describe, expect, it } from 'vitest';
import {
  buildDirectionsStops,
  createExplicitStopFromSelectedPlace,
  createSelectedPlaceFromStopMarker,
  extractPlaceFromMapClick,
  hasValidCoordinates,
  type MapRenderedFeatureLike,
} from './mapPlace';

describe('mapPlace helpers', () => {
  it('prioritizes a POI feature with Vietnamese name, address, category and point coordinates', () => {
    const features: MapRenderedFeatureLike[] = [
      {
        id: 'route-1',
        layer: { id: 'stopra-route-line', type: 'line' },
        properties: { name: 'Route Line' },
      },
      {
        id: 'road-1',
        layer: { id: 'transportation_name', type: 'symbol' },
        properties: { name: 'Nguyễn Huệ', class: 'primary' },
      },
      {
        id: 42,
        layer: { id: 'poi_label', type: 'symbol' },
        geometry: { type: 'Point', coordinates: [106.70123, 10.77543] },
        properties: {
          'name:vi': 'Cà phê Trung Nguyên',
          name: 'Trung Nguyen Coffee',
          subclass: 'cafe',
          'addr:housenumber': '80',
          'addr:street': 'Đồng Khởi',
          'addr:district': 'Quận 1',
        },
      },
    ];

    const selected = extractPlaceFromMapClick(10.775, 106.701, features);

    expect(selected).toEqual({
      id: 'feature-42',
      name: 'Cà phê Trung Nguyên',
      address: '80 Đồng Khởi, Quận 1',
      category: 'Quán cà phê',
      lat: 10.77543,
      lng: 106.70123,
      origin: 'map_feature',
      isRecognized: true,
      source: 'map_feature',
    });
  });

  it('ignores macro geographic labels and returns unrecognized coordinates when no place matches', () => {
    const features: MapRenderedFeatureLike[] = [
      {
        id: 'city-1',
        layer: { id: 'place_city', type: 'symbol' },
        properties: { name: 'Thành phố Hồ Chí Minh', class: 'city' },
      },
      {
        id: 'bg-1',
        layer: { id: 'landcover', type: 'fill' },
        properties: {},
      },
    ];

    const selected = extractPlaceFromMapClick(10.7769, 106.7009, features);

    expect(selected).toEqual({
      id: 'map-point-10.77690-106.70090',
      name: 'Vị trí đã chọn trên bản đồ',
      address: null,
      category: null,
      lat: 10.7769,
      lng: 106.7009,
      origin: 'map_point',
      isRecognized: false,
      source: 'map_pin',
    });
  });

  it('builds a SelectedPlace from a route stop marker preserving stop metadata', () => {
    const selected = createSelectedPlaceFromStopMarker({
      id: 'stop-1',
      label: 'Chợ Bến Thành',
      lat: 10.7725,
      lng: 106.698,
      orderIndex: 1,
      isStart: true,
      isEnd: false,
      address: 'Lê Lợi, Phường Bến Thành, Quận 1',
      source: 'postgis_direct',
      confidence: 0.96,
    });

    expect(selected).toEqual({
      id: 'stop-stop-1',
      name: 'Chợ Bến Thành',
      address: 'Lê Lợi, Phường Bến Thành, Quận 1',
      category: null,
      lat: 10.7725,
      lng: 106.698,
      origin: 'route_stop',
      isRecognized: true,
      source: 'postgis_direct',
      stopId: 'stop-1',
      orderIndex: 1,
      isStart: true,
      isEnd: false,
      confidence: 0.96,
    });
  });

  it('validates coordinates and builds explicit 2-stop directions payloads cleanly', () => {
    expect(hasValidCoordinates(10.7769, 106.7009)).toBe(true);
    expect(hasValidCoordinates(Number.NaN, 106.7)).toBe(false);
    expect(hasValidCoordinates(91, 106.7)).toBe(false);
    expect(hasValidCoordinates(10.7, 181)).toBe(false);

    const destination = {
      id: 'search-81',
      name: 'Landmark 81',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      category: 'Địa danh',
      lat: 10.7949,
      lng: 106.7219,
      origin: 'search_result' as const,
      isRecognized: true,
      source: 'postgis_direct',
      confidence: 0.99,
    };

    const singleStop = createExplicitStopFromSelectedPlace(destination, { isEnd: true });
    expect(singleStop).toEqual({
      id: 'search-81',
      label: 'Landmark 81',
      lat: 10.7949,
      lng: 106.7219,
      is_start: false,
      is_end: true,
      source: 'postgis_direct',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      confidence: 0.99,
    });

    const [originStop, destStop] = buildDirectionsStops(
      { lat: 10.775, lng: 106.701, label: 'Vị trí hiện tại (GPS)' },
      destination,
      'gps',
    );
    expect(originStop).toEqual({
      id: 'origin-gps',
      label: 'Vị trí hiện tại (GPS)',
      lat: 10.775,
      lng: 106.701,
      is_start: true,
      is_end: false,
      source: 'gps',
      confidence: 1,
    });
    expect(destStop.is_start).toBe(false);
    expect(destStop.is_end).toBe(true);
    expect(destStop.label).toBe('Landmark 81');
  });
});
