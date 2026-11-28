import type { JSX, ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatCoordinates, formatSourceLabel } from '../lib/format';
import type { SelectedPlace } from '../types/trip';
import { CloseIcon } from './Icons';

type PlaceCardProps = {
  place: SelectedPlace;
  onClose: () => void;
  notice?: ReactNode;
  actions?: ReactNode;
  className?: string;
};

export function PlaceCard({
  place,
  onClose,
  notice,
  actions,
  className,
}: PlaceCardProps): JSX.Element {
  const coordinatesText = formatCoordinates(place.lat, place.lng);
  const sourceLabel = place.source ? formatSourceLabel(place.source) : null;

  return (
    <section
      aria-label="Thông tin địa điểm"
      className={cn(
        'pointer-events-auto rounded-2xl border border-line bg-surface p-3.5 shadow-lg backdrop-blur',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {place.origin === 'route_stop' && place.orderIndex !== null && place.orderIndex !== undefined ? (
              <span className="rounded-md bg-brand px-2 py-0.5 text-body font-semibold text-white">
                Điểm {place.orderIndex}
              </span>
            ) : null}
            {place.isStart ? (
              <span className="rounded-md bg-brand-soft px-2 py-0.5 text-body font-semibold text-brand">
                Xuất phát
              </span>
            ) : null}
            {place.isEnd ? (
              <span className="rounded-md bg-danger-soft px-2 py-0.5 text-body font-semibold text-danger">
                Kết thúc
              </span>
            ) : null}
            {place.category ? (
              <span className="rounded-md border border-line bg-surface-muted px-2 py-0.5 text-body font-medium text-muted">
                {place.category}
              </span>
            ) : null}
            {sourceLabel ? (
              <span className="rounded-md border border-line bg-surface-soft px-2 py-0.5 text-body text-muted">
                {sourceLabel}
              </span>
            ) : null}
          </div>

          <h2 className="mt-1.5 truncate text-base font-semibold text-ink">{place.name}</h2>

          {place.address ? (
            <p className="mt-0.5 text-body text-muted">{place.address}</p>
          ) : !place.isRecognized ? (
            <p className="mt-0.5 text-body text-muted">Vị trí chưa có tên trên bản đồ</p>
          ) : null}

          {coordinatesText ? (
            <p className="mt-1 text-body text-muted">
              Tọa độ: <span className="font-medium text-ink">{coordinatesText}</span>
            </p>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng thẻ địa điểm"
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        >
          <CloseIcon />
        </button>
      </div>

      {notice ? <div className="mt-3">{notice}</div> : null}

      {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions}</div> : null}
    </section>
  );
}
