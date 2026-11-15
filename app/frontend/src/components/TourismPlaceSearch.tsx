import { useEffect, useRef, useState } from 'react';
import { findTourismPlaces } from '../services/tourismApi';
import type { TourismPlace } from '../types/tourism';

type TourismPlaceSearchProps = { label: string; onSelect: (place: TourismPlace) => void };

export function TourismPlaceSearch({ label, onSelect }: TourismPlaceSearchProps) {
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<TourismPlace[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { generation.current += 1; controller.current?.abort(); }, []);
  const handleSearch = async (): Promise<void> => {
    controller.current?.abort();
    const current = ++generation.current;
    const abort = new AbortController(); controller.current = abort;
    setPending(true); setMessage(null); setPlaces([]);
    try {
      const result = await findTourismPlaces(query.trim(), abort.signal);
      if (generation.current !== current) return;
      setPlaces(result);
      if (!result.length) setMessage('Chưa có địa điểm đã duyệt khớp tìm kiếm. Thử tên khác hoặc dùng lập tuyến thông thường.');
    } catch (failure: unknown) {
      if (generation.current === current) setMessage(failure instanceof Error ? failure.message : 'Tìm kiếm thất bại. Hãy thử lại.');
    } finally { if (generation.current === current) setPending(false); }
  };
  return <section className="space-y-2 rounded-lg border border-line p-3" aria-label={label}>
    <label className="block text-body font-semibold">{label}
      <input value={query} onChange={(event) => { generation.current += 1; controller.current?.abort(); setPending(false); setPlaces([]); setMessage(null); setQuery(event.target.value); }}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void handleSearch(); } }}
        maxLength={120} placeholder="Tên địa điểm đã duyệt tại TP.HCM"
        className="mt-1 min-h-11 w-full rounded-lg border border-line bg-surface px-3 font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" />
    </label>
    <button type="button" onClick={() => void handleSearch()} disabled={pending}
      className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">{pending ? 'Đang tìm...' : 'Tìm địa điểm'}</button>
    {message ? <p role="status" className="text-body text-warning">{message}</p> : null}
    <ul className="max-h-48 space-y-1 overflow-y-auto">{places.map((place) => <li key={place.id}>
      <button type="button" onClick={() => { onSelect(place); setPlaces([]); }}
        className="min-h-11 w-full rounded-lg border border-line p-2 text-left text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">
        {place.name}<span className="block text-muted">{place.address}</span>
      </button>
    </li>)}</ul>
  </section>;
}
