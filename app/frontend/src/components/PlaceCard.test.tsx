import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SelectedPlace } from '../types/trip';
import { PlaceCard } from './PlaceCard';

afterEach(() => {
  cleanup();
});

describe('PlaceCard', () => {
  it('renders recognized place name, address, category, coordinates and close action', () => {
    const onClose = vi.fn();
    const place: SelectedPlace = {
      id: 'feature-1',
      name: 'Nhà thờ Đức Bà',
      address: '01 Công xã Paris, Quận 1',
      category: 'Điểm tham quan',
      lat: 10.77978,
      lng: 106.69902,
      origin: 'map_feature',
      isRecognized: true,
      source: 'map_feature',
    };

    render(<PlaceCard place={place} onClose={onClose} />);

    expect(screen.getByRole('heading', { name: 'Nhà thờ Đức Bà' })).toBeDefined();
    expect(screen.getByText('01 Công xã Paris, Quận 1')).toBeDefined();
    expect(screen.getByText('Điểm tham quan')).toBeDefined();
    expect(screen.getByText('10.77978, 106.69902')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Đóng thẻ địa điểm' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders unrecognized map coordinates clearly and supports custom action buttons', () => {
    const place: SelectedPlace = {
      id: 'map-point-10.77000-106.70000',
      name: 'Vị trí đã chọn trên bản đồ',
      address: null,
      category: null,
      lat: 10.77,
      lng: 106.7,
      origin: 'map_point',
      isRecognized: false,
      source: 'map_pin',
    };

    render(
      <PlaceCard
        place={place}
        onClose={vi.fn()}
        actions={<button type="button">Chỉ đường từ vị trí hiện tại</button>}
      />,
    );

    expect(screen.getByText('Vị trí chưa có tên trên bản đồ')).toBeDefined();
    expect(screen.getByText('10.77000, 106.70000')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' })).toBeDefined();
  });

  it('renders route stop order and role badges for route stop markers', () => {
    const place: SelectedPlace = {
      id: 'stop-1',
      name: 'Landmark 81',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      category: null,
      lat: 10.7949,
      lng: 106.7219,
      origin: 'route_stop',
      isRecognized: true,
      source: 'postgis_direct',
      stopId: 'stop-1',
      orderIndex: 3,
      isStart: false,
      isEnd: true,
    };

    render(<PlaceCard place={place} onClose={vi.fn()} />);

    expect(screen.getByText('Điểm 3')).toBeDefined();
    expect(screen.getByText('Kết thúc')).toBeDefined();
  });

  it('renders optional notice content above multiple action buttons cleanly', () => {
    const place: SelectedPlace = {
      id: 'search-81',
      name: 'Landmark 81',
      address: '720A Điện Biên Phủ, Bình Thạnh',
      category: 'Địa danh',
      lat: 10.7949,
      lng: 106.7219,
      origin: 'search_result',
      isRecognized: true,
      source: 'postgis_direct',
    };

    render(
      <PlaceCard
        place={place}
        onClose={vi.fn()}
        notice={<p role="status">Nhấn nút bên dưới để lấy vị trí hiện tại.</p>}
        actions={
          <>
            <button type="button">Chỉ đường từ vị trí hiện tại</button>
            <button type="button">Thêm vào lộ trình</button>
          </>
        }
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('vị trí hiện tại');
    expect(screen.getByRole('button', { name: 'Chỉ đường từ vị trí hiện tại' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Thêm vào lộ trình' })).toBeDefined();
  });
});
