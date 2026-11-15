import { useEffect, useRef, useState } from 'react';
import { createShare, getSharePreview, getShares, revokeShare, updateSavedTrip } from '../services/tourismApi';
import type { PublicSnapshot, SavedTrip, ShareStatus } from '../types/tourism';
import { PublicItinerary } from './ItineraryDetails';

type SavedTripActionsProps = {
  trip: Pick<SavedTrip, 'id' | 'name' | 'archived'>;
  onChange: (trip: SavedTrip) => void;
};

export function SavedTripActions({ trip, onChange }: SavedTripActionsProps) {
  const [name, setName] = useState(trip.name);
  const [preview, setPreview] = useState<PublicSnapshot | null>(null);
  const [shares, setShares] = useState<ShareStatus[]>([]);
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(false);
  const listGeneration = useRef(0);
  const [listError, setListError] = useState<string | null>(null);
  const refreshShares = async (): Promise<void> => {
    const current = ++listGeneration.current;
    setListError(null);
    try {
      const items = await getShares(trip.id);
      if (mounted.current && listGeneration.current === current) setShares(items);
    } catch {
      if (mounted.current && listGeneration.current === current) {
        setListError('Chưa tải được trạng thái link. Bạn có thể thử lại.');
      }
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refreshShares();
    return () => { mounted.current = false; listGeneration.current += 1; };
  }, [trip.id]);
  const perform = async <T,>(operation: () => Promise<T>, apply: (value: T) => void): Promise<void> => {
    setPending(true); setMessage(null);
    try { const value = await operation(); if (mounted.current) apply(value); }
    catch (error: unknown) { if (mounted.current) setMessage(error instanceof Error ? error.message : 'Thao tác thất bại. Hãy thử lại.'); }
    finally { if (mounted.current) setPending(false); }
  };
  return <section className="space-y-3 rounded-xl border border-line p-3" aria-label="Quản lý chuyến đã lưu">
    <label className="block text-body">Tên bản lưu<input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-line px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={pending || !name.trim()} onClick={() => void perform(() => updateSavedTrip(trip.id, { name }), (value) => { onChange(value); setMessage('Đã đổi tên.'); })} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Đổi tên</button>
      <button type="button" disabled={pending} onClick={() => void perform(() => updateSavedTrip(trip.id, { archived: !trip.archived }), (value) => {
        listGeneration.current += 1;
        onChange(value); setLink(null); setPreview(null);
        setShares((items) => value.archived ? items.map((item) => ({ ...item, revoked_at: new Date().toISOString() })) : items);
        setMessage(value.archived ? 'Đã lưu trữ và thu hồi link chia sẻ.' : 'Đã khôi phục. Link cũ vẫn bị thu hồi.');
      })} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">{trip.archived ? 'Khôi phục' : 'Lưu trữ và thu hồi link'}</button>
      <button type="button" disabled={pending || trip.archived} onClick={() => void perform(() => getSharePreview(trip.id), setPreview)} className="min-h-11 rounded-lg border border-brand-border px-3 text-body text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Xem trước dữ liệu chia sẻ</button>
    </div>
    {preview ? <div className="space-y-3 rounded-lg border border-warning-border p-3">
      <p className="text-body font-semibold">Ai có link đều xem được các dữ liệu sau trong 7 ngày. Đây là bản chụp cố định, không cập nhật khi bạn lập lại.</p>
      <PublicItinerary snapshot={preview} />
      <button type="button" disabled={pending || trip.archived || preview.visits.length < 2} onClick={() => void perform(() => createShare(trip.id), (created) => {
        setLink({ id: created.id, url: new URL(created.path, window.location.origin).toString() });
        setMessage('Đã tạo link chia sẻ, chưa sao chép.');
        void refreshShares();
      })}
        className="min-h-11 rounded-lg bg-brand px-3 text-body text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Tạo link công khai 7 ngày</button>
      {preview.visits.length < 2 ? <p className="text-body text-warning">Cần hai POI sau khi ẩn các điểm riêng tư.</p> : null}
    </div> : null}
    {link ? <div className="space-y-2">
      <label className="block text-body">Link để sao chép thủ công<input readOnly value={link.url} onFocus={(event) => event.target.select()} className="min-h-11 w-full rounded-lg border border-line px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
      <div className="flex gap-2">
        <button type="button" disabled={pending} onClick={() => void perform(async () => {
          if (!navigator.clipboard) throw new Error('Trình duyệt không có Clipboard. Hãy chọn link và sao chép thủ công.');
          await navigator.clipboard.writeText(link.url);
        }, () => setMessage('Đã sao chép link.'))} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Sao chép link</button>
        <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring">Mở link</a>
        {typeof navigator.share === 'function' ? <button type="button" disabled={pending} onClick={() => void perform(() => navigator.share({ url: link.url, title: 'Lịch trình Stopra' }), () => setMessage('Đã chuyển tới chức năng chia sẻ của thiết bị.'))} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Chia sẻ</button> : null}
      </div>
    </div> : null}
    {listError ? <div role="status" className="text-body text-warning">
      <p>{listError}</p>
      <button type="button" disabled={pending} onClick={() => void refreshShares()} className="min-h-11 rounded-lg border border-line px-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Tải lại trạng thái link</button>
    </div> : null}
    <ul className="space-y-2 text-body">{shares.map((share) => <li key={share.id} className="rounded-lg border border-line p-2">
      <p>Hết hạn {new Date(share.expires_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · {share.revoked_at ? 'Đã thu hồi' : new Date(share.expires_at).getTime() <= Date.now() ? 'Đã hết hạn' : 'Có hiệu lực'}</p>
      {!share.revoked_at ? <button type="button" disabled={pending} onClick={() => void perform(() => revokeShare(trip.id, share.id), () => {
        listGeneration.current += 1;
        setShares((items) => items.map((item) => item.id === share.id ? { ...item, revoked_at: new Date().toISOString() } : item));
        if (link?.id === share.id) setLink(null); setMessage('Đã thu hồi link.');
      })} className="min-h-11 rounded-lg border border-line px-3 text-danger hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Thu hồi</button> : null}
    </li>)}</ul>
    {message ? <p role="status" className="text-body text-warning">{message}</p> : null}
  </section>;
}
