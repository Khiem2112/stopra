import type { JSX } from 'react';
import type { UseGeolocationResult } from '../hooks/useGeolocation';
import { cn } from '../lib/cn';

type GpsTrackingControlsProps = {
  gps: UseGeolocationResult;
  onRecenter: () => void;
  onToggleOneShotGps?: () => void;
  compact?: boolean;
};

const TRACKING_STATUS_LABELS = {
  off: 'Theo dõi đang tắt',
  locating: 'Đang chờ tín hiệu GPS',
  tracking: 'Đang theo dõi khi mở ứng dụng',
  paused: 'Đã tạm dừng vì ứng dụng không hiển thị',
  error: 'GPS cần kiểm tra lại',
} as const;

export function GpsTrackingControls({
  gps,
  onRecenter,
  onToggleOneShotGps,
  compact = false,
}: GpsTrackingControlsProps): JSX.Element {
  const fix = gps.trackedPosition;
  const warning = gps.isStale || gps.isInaccurate || gps.trackingStatus === 'error';

  return (
    <section
      aria-label="Theo dõi GPS"
      className={cn(
        compact
          ? 'rounded-xl border border-line bg-surface-muted p-2.5'
          : 'mt-2 rounded-xl border border-line bg-surface p-3 shadow-sm',
      )}
    >
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={gps.isTracking}
          onClick={gps.isTracking ? gps.stopTracking : gps.startTracking}
          className={cn(
            'min-h-11 rounded-lg border px-3 text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-60',
            gps.isTracking
              ? 'border-brand-border bg-brand text-white hover:bg-brand-hover'
              : 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover',
          )}
        >
          {gps.isTracking ? 'Dừng theo dõi GPS' : 'Theo dõi GPS'}
        </button>

        <button
          type="button"
          onClick={onRecenter}
          disabled={!fix && !gps.position}
          className="min-h-11 rounded-lg border border-line bg-surface px-3 text-body font-medium text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          Về vị trí GPS
        </button>

        {onToggleOneShotGps ? (
          <button
            type="button"
            onClick={onToggleOneShotGps}
            disabled={gps.status === 'locating'}
            aria-pressed={gps.position !== null}
            className={cn(
              'min-h-11 rounded-lg border px-3 text-body font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60',
              gps.position
                ? 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover'
                : 'border-line bg-surface text-ink hover:bg-surface-hover',
            )}
          >
            {gps.status === 'locating'
              ? 'Đang định vị...'
              : gps.position
                ? 'Tắt GPS xuất phát'
                : 'Lấy GPS xuất phát'}
          </button>
        ) : null}
      </div>

      <div role="status" className={cn('mt-2 text-body', warning ? 'text-warning' : 'text-muted')}>
        <p>{TRACKING_STATUS_LABELS[gps.trackingStatus]}</p>
        {fix ? (
          <p>
            {new Date(fix.timestamp).toLocaleTimeString('vi-VN', {
              timeZone: 'Asia/Ho_Chi_Minh',
            })}
            {' · '}Sai số khoảng {Math.ceil(fix.accuracy)} m
            {gps.isStale ? ' · Vị trí đã cũ' : ''}
            {gps.isInaccurate ? ' · Độ chính xác thấp' : ''}
          </p>
        ) : null}
        {gps.trackingError ? <p>{gps.trackingError}</p> : null}
        {gps.error ? <p>{gps.error}</p> : null}
      </div>

      <p className="mt-1 text-body text-muted">
        Chỉ theo dõi khi đang hiển thị; không lưu vệt hoặc tự đổi điểm đầu.
      </p>
    </section>
  );
}
