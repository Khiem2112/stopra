import { useEffect, useRef, useState } from 'react';
import { getHistory, getSavedTrip } from '../services/tourismApi';
import type { Account, HistoryPage, SavedTrip } from '../types/tourism';

type TripHistoryPanelProps = { account: Account; refresh: number; onOpen: (trip: SavedTrip) => void };

export function TripHistoryPanel({ account, refresh, onOpen }: TripHistoryPanelProps) {
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const [search, setSearch] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const submitted = useRef(new URLSearchParams());
  useEffect(() => {
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort;
    const current = ++generation.current;
    setPending(true); setError(null);
    const params = new URLSearchParams(submitted.current);
    if (cursor) params.set('cursor', cursor);
    void getHistory(params, abort.signal).then((result) => {
      if (current === generation.current) setPage(result);
    }).catch((failure: unknown) => {
      if (current === generation.current) setError(failure instanceof Error ? failure.message : 'Không tải được lịch sử.');
    }).finally(() => { if (current === generation.current) setPending(false); });
    return () => { generation.current += 1; abort.abort(); };
  }, [account.email, cursor, refresh, search]);
  const handleOpen = async (id: string): Promise<void> => {
    const current = ++generation.current;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    setPending(true); setError(null);
    try { const trip = await getSavedTrip(id, abort.signal); if (current === generation.current) onOpen(trip); }
    catch (failure: unknown) { if (current === generation.current) setError(failure instanceof Error ? failure.message : 'Không mở được chuyến.'); }
    finally { if (current === generation.current) setPending(false); }
  };
  return <section className="space-y-2 rounded-xl border border-line bg-surface p-3" aria-label="Lịch sử kế hoạch">
    <h2 className="font-semibold">Tìm kế hoạch đã lưu</h2>
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      const params = new URLSearchParams({ q: query, archived: String(archived) });
      if (from) params.set('from_date', from); if (to) params.set('to_date', to);
      submitted.current = params; setCursor(null); setSearch((value) => value+1);
    }}>
      <input aria-label="Tên chuyến hoặc địa điểm" placeholder="Tên chuyến hoặc địa điểm, có/không dấu" value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} className="min-h-11 w-full rounded-lg border border-line px-3 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" />
      <div className="grid grid-cols-2 gap-2 text-body">
        <label>Từ ngày tạo<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="min-h-11 w-full rounded border border-line px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
        <label>Đến ngày tạo<input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="min-h-11 w-full rounded border border-line px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-body"><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} />Chỉ xem đã lưu trữ</label>
      <button disabled={pending} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">{pending ? 'Đang tải...' : 'Tìm lịch sử'}</button>
    </form>
    {error ? <p role="alert" className="text-body text-warning">{error} Đăng nhập lại nếu phiên đã hết hạn.</p> : null}
    {page && !page.items.length ? <p className="text-body text-muted">Chưa có kế hoạch khớp bộ lọc. Bạn có thể lập lịch và chủ động lưu vào tài khoản.</p> : null}
    <ul>{page?.items.map((item) => <li key={item.id}>
      <button type="button" disabled={pending} onClick={() => void handleOpen(item.id)} className="my-1 min-h-11 w-full rounded-lg border border-line p-2 text-left text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">
        {item.name}<span className="block text-muted">{new Date(item.created_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</span>
      </button>
    </li>)}</ul>
    <div className="flex gap-2">
      {cursor ? <button type="button" disabled={pending} onClick={() => setCursor(null)} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Về đầu</button> : null}
      {page?.next_cursor ? <button type="button" disabled={pending} onClick={() => setCursor(page.next_cursor)} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Trang tiếp</button> : null}
    </div>
  </section>;
}
