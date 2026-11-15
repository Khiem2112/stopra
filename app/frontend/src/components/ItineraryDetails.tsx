import { formatDistanceMeters, formatDurationSeconds } from '../lib/format';
import { googleMapsChunks } from '../lib/mapsExport';
import type { CostEstimate, DayAlternative, PublicSnapshot } from '../types/tourism';
import type { CoordinateInput } from '../types/trip';

export function formatVnd(value: number): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(value);
}
export function localTime(value: string): string {
  return new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}
export function CostSummary({ cost }: { cost: CostEstimate }) {
  return <div className="rounded-lg border border-line bg-surface-soft p-3 text-body">
    <p className="font-semibold">Các khoản đã có giá cho {cost.people} người: {formatVnd(cost.known_minimum_vnd)} – {formatVnd(cost.known_maximum_vnd)}</p>
    <p>{cost.complete ? 'Đủ giá cho các hoạt động được liệt kê.' : `Chưa đủ giá (${cost.missing_place_ids.length} điểm); chưa xác nhận trong ngân sách.`}</p>
    <p className="mt-1 text-muted">{cost.scope}</p>
  </div>;
}
export function MapsExportLinks({ points }: { points: readonly CoordinateInput[] }) {
  const urls = googleMapsChunks(points);
  return <section className="space-y-1 text-body" aria-label="Xuất Google Maps">
    <p className="text-muted">Google Maps tự tính lại đường và thời gian. Mở từng chặng theo thứ tự; một số sản phẩm Google không hỗ trợ điểm trung gian.</p>
    {urls.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer"
      className="mr-2 inline-flex min-h-11 items-center rounded-lg border border-brand-border px-3 text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring">Google Maps · chặng {index+1}</a>)}
  </section>;
}

type ItineraryDetailsProps = {
  alternative: DayAlternative;
  pinnedIds: readonly number[];
  onPin?: (id: number) => void;
  onRemove?: (id: number) => void;
};

export function ItineraryDetails({ alternative, pinnedIds, onPin, onRemove }: ItineraryDetailsProps) {
  return <section className="space-y-3" aria-label="Chi tiết lịch trình">
    {alternative.estimated_schedule ? <p role="status" className="rounded-lg border border-warning-border bg-warning-soft p-3 text-body text-warning">Đang dùng tuyến thẳng Haversine. Thời gian là ước lượng, không bảo đảm lịch đường bộ.</p> : null}
    <p className="text-body">Tổng {formatDurationSeconds(alternative.elapsed_seconds)} · Di chuyển {formatDurationSeconds(alternative.route.total_duration_seconds)} · Chờ {formatDurationSeconds(alternative.waiting_seconds)} · Ghé thăm {formatDurationSeconds(alternative.visit_seconds)} · {formatDistanceMeters(alternative.route.total_distance_meters)}</p>
    <CostSummary cost={alternative.cost} />
    <ul className="space-y-1 text-body text-muted">{alternative.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    <ol className="space-y-2">{alternative.visits.map((visit) => <li key={visit.place.id} className="rounded-lg border border-line p-3 text-body">
      <p className="font-semibold">{localTime(visit.starts_at)}–{localTime(visit.ends_at)} · {visit.place.name}</p>
      <p className="text-muted">Đến {localTime(visit.arrival_at)} · Chờ {formatDurationSeconds(visit.waiting_seconds)}</p>
      {visit.price ? <p>{formatVnd(visit.price.minimum)}–{formatVnd(visit.price.maximum)} / {visit.price.unit === 'person' ? 'người' : 'nhóm'} · <a href={visit.price.source_url} target="_blank" rel="noreferrer" className="underline">Nguồn giá</a> · Xác minh {visit.price.verified_on}</p> : <p className="text-warning">Chưa có giá còn hiệu lực; không tính thành miễn phí.</p>}
      <p className="text-muted">Nguồn địa điểm: {visit.place.data_source}. {visit.place.provenance.map((p) => `${p.source}: ${p.source_id} (${p.licenses ?? 'xem nguồn'})`).join('; ')}</p>
      <a href={visit.place.metadata.source_url} target="_blank" rel="noreferrer" className="text-brand underline">Nguồn nội dung, xác minh {visit.place.metadata.verified_on}</a>
      {onPin || onRemove ? <div className="mt-2 flex gap-2">
        {onPin ? <button type="button" aria-pressed={pinnedIds.includes(visit.place.id)} onClick={() => onPin(visit.place.id)} className="min-h-11 rounded-lg border border-line px-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">{pinnedIds.includes(visit.place.id) ? 'Bỏ ghim' : 'Ghim điểm'}</button> : null}
        {onRemove ? <button type="button" onClick={() => onRemove(visit.place.id)} className="min-h-11 rounded-lg border border-line px-3 text-danger hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Bỏ điểm và tính lại</button> : null}
      </div> : null}
    </li>)}</ol>
    <MapsExportLinks points={alternative.route.ordered_stops} />
    <p className="text-body text-muted">Dữ liệu OpenStreetMap contributors (ODbL) và nguồn Overture được ghi tại từng điểm. <a href="/licenses/CDLA-Permissive-2.0.txt" className="underline">CDLA Permissive 2.0</a>.</p>
  </section>;
}

export function PublicItinerary({ snapshot }: { snapshot: PublicSnapshot }) {
  return <section className="space-y-3">
    <p className="text-body text-muted">{snapshot.notice}</p>
    {snapshot.estimated_schedule ? <p className="text-body text-warning">Lịch gốc dùng Haversine dự phòng, thời gian chỉ là ước lượng.</p> : null}
    <CostSummary cost={snapshot.cost} />
    <ol className="space-y-2">{snapshot.visits.map((visit) => <li key={visit.place.id} className="rounded-lg border border-line p-3 text-body">
      <p className="font-semibold">{localTime(visit.starts_at)}–{localTime(visit.ends_at)} · {visit.place.name}</p>
      {visit.price ? <p>{formatVnd(visit.price.minimum)}–{formatVnd(visit.price.maximum)} / {visit.price.unit === 'person' ? 'người' : 'nhóm'} · <a className="underline" href={visit.price.source_url} target="_blank" rel="noreferrer">Nguồn giá</a> · {visit.price.verified_on}</p> : <p>Chưa có giá còn hiệu lực.</p>}
      <p className="text-muted">{visit.place.provenance.map((p) => `${p.source}: ${p.source_id}; ${p.licenses ?? ''}`).join(' · ')}</p>
    </li>)}</ol>
    <MapsExportLinks points={snapshot.visits.map((visit) => visit.place)} />
    <p className="text-body text-muted">OpenStreetMap contributors, ODbL. <a href="/licenses/CDLA-Permissive-2.0.txt" className="underline">CDLA Permissive 2.0</a>.</p>
  </section>;
}
