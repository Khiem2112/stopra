import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createShare, getSharePreview, getShares } from '../services/tourismApi';
import type { PublicSnapshot, ShareStatus } from '../types/tourism';
import { SavedTripActions } from './SavedTripActions';

vi.mock('../services/tourismApi', () => ({
  createShare: vi.fn(), getSharePreview: vi.fn(), getShares: vi.fn(),
  revokeShare: vi.fn(), updateSavedTrip: vi.fn(),
}));
vi.mock('./ItineraryDetails', () => ({ PublicItinerary: () => <p>Public snapshot preview</p> }));

afterEach(() => { cleanup(); Reflect.deleteProperty(navigator, 'clipboard'); });

const preview: PublicSnapshot = {
    schema_version: 1, travel_mode: 'driving', estimated_schedule: false, notice: 'test',
    cost: { known_minimum_vnd: 0, known_maximum_vnd: 0, missing_place_ids: [],
      complete: true, within_budget: true, people: 1, scope: 'test' },
    visits: [1, 2].map((id) => ({ place: { id, name: `Test ${id}`, lat: 10.77, lng: 106.7,
      address: null, data_source: 'test', provenance: [] }, starts_at: '2026-11-27T08:00:00+07:00',
      ends_at: '2026-11-27T09:00:00+07:00', price: null, group_minimum_vnd: null,
      group_maximum_vnd: null })),
};

it('keeps the created link when status refresh or clipboard fails', async () => {
  vi.mocked(getShares).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('refresh failed'));
  vi.mocked(getSharePreview).mockResolvedValue(preview);
  vi.mocked(createShare).mockResolvedValue({ id: 'share-id', path: '/shared/test-token', expires_at: '2026-12-04T08:00:00+07:00' });
  Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard bị chặn.')) } });
  render(<SavedTripActions trip={{ id: 'trip-id', name: 'Test', archived: false }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Xem trước dữ liệu chia sẻ' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo link công khai 7 ngày' }));
  const link = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Link để sao chép thủ công' });
  expect(link.value).toContain('/shared/test-token');
  expect(await screen.findByText('Chưa tải được trạng thái link. Bạn có thể thử lại.')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Sao chép link' }));
  expect(await screen.findByText('Clipboard bị chặn.')).toBeDefined();
  expect(screen.queryByText('Đã sao chép link.')).toBeNull();
  expect(link.value).toContain('/shared/test-token');
});

it('keeps loading revocation controls when the user copies the new link immediately', async () => {
  let finishRefresh: ((items: ShareStatus[]) => void) | undefined;
  vi.mocked(getShares).mockResolvedValueOnce([]).mockImplementationOnce(
    () => new Promise((resolve) => { finishRefresh = resolve; }),
  );
  vi.mocked(getSharePreview).mockResolvedValue(preview);
  vi.mocked(createShare).mockResolvedValue({ id: 'share-id', path: '/shared/test-token', expires_at: '2026-12-04T08:00:00+07:00' });
  Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) } });
  render(<SavedTripActions trip={{ id: 'trip-id', name: 'Test', archived: false }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Xem trước dữ liệu chia sẻ' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo link công khai 7 ngày' }));
  await screen.findByRole('textbox', { name: 'Link để sao chép thủ công' });
  fireEvent.click(screen.getByRole('button', { name: 'Sao chép link' }));
  await screen.findByText('Đã sao chép link.');
  finishRefresh?.([{ id: 'share-id', created_at: '2026-11-27T08:00:00+07:00',
    expires_at: '2026-12-04T08:00:00+07:00', revoked_at: null }]);
  expect(await screen.findByRole('button', { name: 'Thu hồi' })).toBeDefined();
});
