import { useEffect, useMemo, useState } from 'react';
import { getPublicShare } from '../services/tourismApi';
import type { PublicSnapshot } from '../types/tourism';
import type { StopMarkerItem } from '../types/trip';
import { MapCanvas } from './MapCanvas';
import { PublicItinerary } from './ItineraryDetails';

export function PublicSharedPage({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(null);
  const [expiresAt, setExpiresAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setError(null); setSnapshot(null);
    void getPublicShare(token, controller.signal).then((result) => {
      if (active) { setSnapshot(result.snapshot); setExpiresAt(result.expires_at); }
    }).catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : 'Không mở được link.'); });
    return () => { active = false; controller.abort(); };
  }, [retry, token]);
  const markers = useMemo<StopMarkerItem[]>(() => snapshot?.visits.map((visit, index) => ({
    id: String(visit.place.id), label: visit.place.name, lat: visit.place.lat, lng: visit.place.lng,
    orderIndex: index+1, isStart: index === 0, isEnd: index === snapshot.visits.length-1,
  })) ?? [], [snapshot]);
  return <main className="min-h-dvh bg-canvas text-ink md:grid md:grid-cols-[440px_1fr]">
    <div className="h-[36dvh] md:sticky md:top-0 md:col-start-2 md:row-start-1 md:h-dvh">
      <MapCanvas embedded markers={markers} geometry={null} routingMode={null} gpsPosition={null} focusedStopId={null} mapPickTarget={null} onMapPick={() => undefined} onCancelMapPick={() => undefined} />
    </div>
    <section className="space-y-3 p-4 md:col-start-1 md:row-start-1">
      <h1 className="text-xl font-bold">Lịch trình Stopra được chia sẻ</h1>
      <a href="/day" className="inline-flex min-h-11 items-center text-brand underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring">Lập lịch của bạn</a>
      {error ? <div role="alert" className="space-y-2 text-body text-warning"><p>{error} Link có thể sai, đã hết hạn hoặc bị thu hồi.</p><button type="button" onClick={() => setRetry((value) => value+1)} className="min-h-11 rounded-lg border border-line px-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Thử lại</button></div> : snapshot ? <>
        <p className="text-body text-muted">Hết hạn {new Date(expiresAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</p>
        <PublicItinerary snapshot={snapshot} />
      </> : <p role="status" className="text-body text-muted">Đang mở lịch trình được chia sẻ...</p>}
    </section>
  </main>;
}
