import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDayPlanner } from '../hooks/useDayPlanner';
import { cn } from '../lib/cn';
import { formatDurationSeconds } from '../lib/format';
import { saveDay } from '../services/tourismApi';
import type { Account, DayPlanRequest, SavedTrip, TourismPlace } from '../types/tourism';
import type { StopMarkerItem } from '../types/trip';
import { AccountPanel } from './AccountPanel';
import { CostSummary, ItineraryDetails } from './ItineraryDetails';
import { MapCanvas } from './MapCanvas';
import { SavedTripActions } from './SavedTripActions';
import { TourismPlaceSearch } from './TourismPlaceSearch';
import { TripHistoryPanel } from './TripHistoryPanel';

function todayLocal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

const FIELD = 'mt-1 min-h-11 w-full rounded-lg border border-line bg-surface px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring';
const BUTTON = 'min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50';

export function DayPlannerPage() {
  const planner = useDayPlanner();
  const [form, setForm] = useState<DayPlanRequest>({ start_place_id: 0, end_place_id: null,
    start_at: `${todayLocal()}T08:00:00+07:00`, available_minutes: 480, people: 1, budget_vnd: 1_000_000,
    interests: [], required_place_ids: [], excluded_place_ids: [], max_visits: 4, travel_mode: 'driving' });
  const [labels, setLabels] = useState<Record<number, string>>({});
  const [account, setAccount] = useState<Account | null>(null);
  const [saved, setSaved] = useState<SavedTrip | null>(null);
  const [name, setName] = useState('Một ngày tại TP.HCM');
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [dirty, setDirty] = useState(false);
  const saveGeneration = useRef(0);
  const currentEmail = useRef<string | null>(null);
  useEffect(() => () => { saveGeneration.current += 1; }, []);
  const handleAccount = useCallback((next: Account | null): void => {
    if (currentEmail.current !== next?.email) {
      saveGeneration.current += 1;
      if (currentEmail.current !== null) {
        planner.reset(); setSaved(null); setLabels({}); setMessage(null); setDirty(false);
        setForm({ start_place_id: 0, end_place_id: null, start_at: `${todayLocal()}T08:00:00+07:00`,
          available_minutes: 480, people: 1, budget_vnd: 1_000_000, interests: [],
          required_place_ids: [], excluded_place_ids: [], max_visits: 4, travel_mode: 'driving' });
      }
    }
    currentEmail.current = next?.email ?? null; setAccount(next);
  }, [planner.reset]);
  const selected = planner.selected;
  useEffect(() => {
    if (selected) setLabels((previous) => ({ ...previous,
      ...Object.fromEntries(selected.visits.map((visit) => [visit.place.id, visit.place.name])),
    }));
  }, [selected]);
  const change = (changes: Partial<DayPlanRequest>): void => {
    saveGeneration.current += 1;
    planner.cancelPending(); setForm((previous) => ({ ...previous, ...changes })); setDirty(true);
  };
  const handlePlan = async (request: DayPlanRequest): Promise<void> => {
    saveGeneration.current += 1;
    setMessage(null);
    if (await planner.plan(request)) { setSaved(null); setDirty(false); }
  };
  const handleOpen = useCallback((trip: SavedTrip): void => {
    saveGeneration.current += 1;
    planner.showSnapshot(trip); setSaved(trip); setForm(trip.request_payload); setName(trip.name);
    setDirty(false); setMessage(null);
    setLabels(Object.fromEntries(trip.snapshot.route.ordered_stops.map((stop) => [Number(stop.id.split(':')[1]), stop.label])));
  }, [planner.showSnapshot]);
  const markers = useMemo<StopMarkerItem[]>(() => selected?.route.ordered_stops.map((stop) => ({
    id: stop.id, label: stop.label, lat: stop.lat, lng: stop.lng, orderIndex: stop.order_index,
    isStart: stop.is_start, isEnd: stop.is_end,
  })) ?? [], [selected]);
  const handleChoose = (place: TourismPlace, role: 'start' | 'end' | 'required'): void => {
    setLabels((previous) => ({ ...previous, [place.id]: place.name }));
    if (role === 'required') {
      change({ required_place_ids: [...new Set([...form.required_place_ids, place.id])],
        excluded_place_ids: form.excluded_place_ids.filter((id) => id !== place.id) });
    } else {
      change({ ...(role === 'start' ? { start_place_id: place.id } : { end_place_id: place.id }),
        required_place_ids: form.required_place_ids.filter((id) => id !== place.id),
        excluded_place_ids: form.excluded_place_ids.filter((id) => id !== place.id) });
    }
  };
  const datePart = form.start_at.slice(0, 10);
  const timePart = form.start_at.slice(11, 16);
  return <main className="h-dvh overflow-y-auto bg-canvas text-ink md:grid md:grid-cols-[440px_1fr] md:overflow-hidden">
    <div className="sticky top-0 z-0 h-[34dvh] md:col-start-2 md:row-start-1 md:h-dvh">
      <MapCanvas embedded markers={markers} geometry={selected?.route.geometry ?? null} routingMode={selected?.route.routing_mode ?? null} gpsPosition={null} focusedStopId={null} mapPickTarget={null} onMapPick={() => undefined} onCancelMapPick={() => undefined} />
    </div>
    <div className="relative z-10 space-y-4 bg-canvas p-3 md:col-start-1 md:row-start-1 md:overflow-y-auto">
      <header><a href="/" className="inline-flex min-h-11 items-center text-brand underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring">Về bản đồ và GPS</a><h1 className="text-xl font-bold">Khám phá TP.HCM trong một ngày</h1><p className="mt-1 text-body text-muted">Ô tô · giờ TP.HCM · địa điểm có nội dung đã duyệt</p></header>
      <AccountPanel account={account} onAccount={handleAccount} />
      <form className="space-y-3 rounded-xl border border-line bg-surface p-3" onSubmit={(event) => { event.preventDefault(); void handlePlan(form); }}>
        <h2 className="font-semibold">Điều kiện chuyến đi</h2>
        <p className="text-body">Điểm đầu: {labels[form.start_place_id] ?? (form.start_place_id || 'Chưa chọn')}</p>
        <TourismPlaceSearch label="Chọn điểm xuất phát" onSelect={(place) => handleChoose(place, 'start')} />
        <p className="text-body">Điểm cuối: {form.end_place_id ? labels[form.end_place_id] ?? form.end_place_id : 'Không cố định'}</p>
        <TourismPlaceSearch label="Điểm cuối (tùy chọn)" onSelect={(place) => handleChoose(place, 'end')} />
        {form.end_place_id ? <button type="button" className={BUTTON} onClick={() => change({ end_place_id: null })}>Bỏ điểm cuối</button> : null}
        <div className="grid grid-cols-2 gap-2 text-body">
          <label>Ngày đi<input type="date" required value={datePart} className={FIELD} onChange={(event) => change({ start_at: `${event.target.value}T${timePart}:00+07:00` })} /></label>
          <label>Giờ bắt đầu<input type="time" required value={timePart} className={FIELD} onChange={(event) => change({ start_at: `${datePart}T${event.target.value}:00+07:00` })} /></label>
          <label>Số phút có thể đi<input type="number" required min={30} max={960} value={form.available_minutes} className={FIELD} onChange={(event) => change({ available_minutes: Number(event.target.value) })} /></label>
          <label>Số người<input type="number" required min={1} max={50} value={form.people} className={FIELD} onChange={(event) => change({ people: Number(event.target.value) })} /></label>
          <label>Ngân sách nhóm (VND)<input type="number" required min={0} max={50_000_000_000} value={form.budget_vnd} className={FIELD} onChange={(event) => change({ budget_vnd: Number(event.target.value) })} /></label>
          <label>Tối đa điểm ghé<input type="number" required min={1} max={8} value={form.max_visits} className={FIELD} onChange={(event) => change({ max_visits: Number(event.target.value) })} /></label>
        </div>
        <p className="text-body text-muted">Ngân sách gồm vé/hoạt động và ăn uống có giá; chưa gồm xăng, taxi, đỗ xe, lưu trú và mua sắm. Giá chưa biết không được coi là miễn phí.</p>
        <label className="block text-body">Sở thích, cách nhau bằng dấu phẩy<input value={form.interests.join(',')} maxLength={400} className={FIELD} placeholder="lịch sử, ẩm thực, thiên nhiên" onChange={(event) => change({ interests: event.target.value.split(',') })} /></label>
        <TourismPlaceSearch label="Thêm điểm bắt buộc" onSelect={(place) => handleChoose(place, 'required')} />
        <div className="flex flex-wrap gap-1">{form.required_place_ids.map((id) => <button key={id} type="button" className={BUTTON} onClick={() => change({ required_place_ids: form.required_place_ids.filter((value) => value !== id) })}>Bỏ ghim {labels[id] ?? id}</button>)}</div>
        {form.excluded_place_ids.length ? <button type="button" className={BUTTON} onClick={() => change({ excluded_place_ids: [] })}>Cho phép lại {form.excluded_place_ids.length} điểm đã loại</button> : null}
        <button disabled={planner.pending || !form.start_place_id || form.required_place_ids.length > form.max_visits} className="min-h-12 w-full rounded-lg bg-brand px-3 font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">{planner.pending ? 'Đang tính các phương án...' : 'Lập lịch và so sánh'}</button>
        {dirty ? <p role="status" className="text-body text-warning">Form đã thay đổi. Nhấn lập lịch để áp dụng; bản đồ vẫn là kết quả trước.</p> : null}
      </form>
      {planner.error ? <p role="alert" className="rounded-lg border border-warning-border p-3 text-body text-warning">{planner.error} Dữ liệu nhập và kết quả trước vẫn được giữ.</p> : null}
      {planner.result ? <section className="space-y-3 rounded-xl border border-line bg-surface p-3" aria-label="Các phương án">
        <h2 className="font-semibold">{saved ? `Bản lưu: ${saved.name}` : 'So sánh phương án'}</h2>
        {planner.result.messages.map((text) => <p key={text} className="text-body text-muted">{text}</p>)}
        <div className="space-y-2">{planner.result.alternatives.map((option) => <button key={option.id} type="button" aria-pressed={option.id === selected?.id} onClick={() => {
          saveGeneration.current += 1;
          if (selected?.id !== option.id) setSaved(null);
          planner.select(option.id);
        }} className={cn('w-full rounded-lg border p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring hover:bg-surface-hover disabled:opacity-50', option.id === selected?.id ? 'border-brand-border bg-brand-soft' : 'border-line')}>
          <p className="font-semibold">{{ interests: 'Theo sở thích', saving: 'Ưu tiên giá có nguồn', less_travel: 'Ưu tiên ít di chuyển' }[option.strategy]}</p>
          <p className="text-body">{option.visits.map((visit) => visit.place.name).join(' -> ')} · {formatDurationSeconds(option.elapsed_seconds)}</p>
          <CostSummary cost={option.cost} />
        </button>)}</div>
        {selected ? <ItineraryDetails alternative={selected} pinnedIds={form.required_place_ids} onPin={saved ? undefined : (id) => {
          const pinned = form.required_place_ids.includes(id);
          change({ required_place_ids: pinned ? form.required_place_ids.filter((value) => value !== id) : [...form.required_place_ids, id] });
        }} onRemove={saved ? undefined : (id) => {
          const request = { ...form, required_place_ids: form.required_place_ids.filter((value) => value !== id), excluded_place_ids: [...new Set([...form.excluded_place_ids, id])] };
          change(request); void handlePlan(request);
        }} /> : null}
        {selected && planner.result.plan_id ? <div className="space-y-2">
          <label className="block text-body">Tên chuyến<input value={name} maxLength={120} className={FIELD} onChange={(event) => setName(event.target.value)} /></label>
          <button type="button" className={BUTTON} disabled={!account || saving || !name.trim() || planner.pending} onClick={() => {
            const result = planner.result; const optionId = selected.id;
            if (!result) return;
            setSaving(true); setMessage(null);
            const current = ++saveGeneration.current;
            void saveDay(name, result, optionId).then((trip) => {
              if (current !== saveGeneration.current) return;
              setSaved(trip); setRefresh((value) => value+1); setMessage('Đã lưu bản chụp vào tài khoản.');
            }).catch((failure: unknown) => {
              if (current === saveGeneration.current) setMessage(failure instanceof Error ? failure.message : 'Lưu thất bại.');
            }).finally(() => setSaving(false));
          }}>{saving ? 'Đang lưu...' : 'Lưu bản chụp kế hoạch'}</button>
          {!account ? <p className="text-body text-muted">Đăng nhập để lưu; kết quả hiện tại được giữ trong một giờ.</p> : null}
        </div> : null}
        {saved && account ? <>
          <button type="button" className={BUTTON} disabled={planner.pending} onClick={() => {
            const source = saved;
            void planner.replan(source.id, form.start_at).then((ok) => {
              if (ok) {
                setForm({ ...source.request_payload, start_at: form.start_at, required_place_ids: source.snapshot.visits.map((visit) => visit.place.id) });
                setSaved(null); setDirty(false);
              }
            });
          }}>Lập lại bản lưu với ngày/giờ trên form</button>
          <SavedTripActions key={saved.id} trip={saved} onChange={(trip) => { setSaved(trip); setRefresh((value) => value+1); }} />
        </> : null}
      </section> : null}
      {message ? <p role="status" className="text-body text-warning">{message}</p> : null}
      {account ? <TripHistoryPanel key={account.email} account={account} refresh={refresh} onOpen={handleOpen} /> : null}
    </div>
  </main>;
}
