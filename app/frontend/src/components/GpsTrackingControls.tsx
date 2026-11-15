import type { UseGeolocationResult } from '../hooks/useGeolocation';
import { cn } from '../lib/cn';

type GpsTrackingControlsProps = {
  gps: UseGeolocationResult;
  onRecenter: () => void;
};

export function GpsTrackingControls({ gps, onRecenter }: GpsTrackingControlsProps) {
  const fix = gps.trackedPosition;
  const warning = gps.isStale || gps.isInaccurate || gps.trackingStatus === 'error';
  const labels = {
    off: 'Theo dõi đang tắt', locating: 'Đang chờ tín hiệu GPS', tracking: 'Đang theo dõi khi mở ứng dụng',
    paused: 'Đã tạm dừng vì ứng dụng không hiển thị', error: 'GPS cần kiểm tra lại',
  };
  return (
    <section aria-label="Theo dõi GPS" className="mt-2 rounded-xl border border-line bg-surface p-3 shadow-sm">
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={gps.isTracking}
          onClick={gps.isTracking ? gps.stopTracking : gps.startTracking}
          className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-60">
          {gps.isTracking ? 'Dừng theo dõi GPS' : 'Theo dõi GPS'}
        </button>
        <button type="button" onClick={onRecenter} disabled={!fix && !gps.position}
          className="min-h-11 rounded-lg border border-line px-3 text-body text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">
          Về vị trí GPS
        </button>
      </div>
      <div role="status" className={cn('mt-2 text-body', warning ? 'text-warning' : 'text-muted')}>
        <p>{labels[gps.trackingStatus]}</p>
        {fix ? <p>
          {new Date(fix.timestamp).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
          {' · '}Sai số khoảng {Math.ceil(fix.accuracy)} m
          {gps.isStale ? ' · Vị trí đã cũ' : ''}
          {gps.isInaccurate ? ' · Độ chính xác thấp' : ''}
        </p> : null}
        {gps.trackingError ? <p>{gps.trackingError}</p> : null}
      </div>
      <p className="mt-1 text-body text-muted">Chỉ theo dõi khi đang hiển thị; không lưu vệt hoặc tự đổi điểm đầu.</p>
    </section>
  );
}
