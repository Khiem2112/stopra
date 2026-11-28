import type { JSX } from 'react';
import type { UnifiedSearchPanelState } from '../hooks/useUnifiedSearch';
import {
  formatConfidencePercent,
  formatDistanceMeters,
  formatPlaceCategoryLabel,
  formatSourceLabel,
} from '../lib/format';
import type { PlaceCandidate } from '../types/trip';
import { CloseIcon } from './Icons';

type UnifiedSearchPanelProps = {
  panel: UnifiedSearchPanelState;
  onSelectCandidate: (candidate: PlaceCandidate) => void;
  onChoosePlaceSearch: () => void;
  onChooseRoutePlan: () => void;
  onChoosePlaceFromNoRoute?: () => void;
  onOpenManualPanel?: () => void;
  onRetrySearch: () => void;
  onEditQuery: () => void;
  onPickOnMap: () => void;
  onDismiss: () => void;
};

export function UnifiedSearchPanel({
  panel,
  onSelectCandidate,
  onChoosePlaceSearch,
  onChooseRoutePlan,
  onChoosePlaceFromNoRoute,
  onOpenManualPanel,
  onRetrySearch,
  onEditQuery,
  onPickOnMap,
  onDismiss,
}: UnifiedSearchPanelProps): JSX.Element | null {
  if (panel.kind === 'idle') {
    return null;
  }

  if (panel.kind === 'loading') {
    return (
      <section
        role="status"
        aria-live="polite"
        aria-label="Đang tìm địa điểm"
        className="mb-2 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-body text-muted shadow-lg backdrop-blur"
      >
        {panel.purpose === 'directions_destination'
          ? `Đang tìm điểm đích "${panel.query}" trong dữ liệu PostGIS...`
          : panel.mode === 'nearby'
            ? `Đang tìm địa điểm cho "${panel.query}" trong dữ liệu PostGIS...`
            : `Đang tìm "${panel.query}" trong dữ liệu PostGIS...`}
      </section>
    );
  }

  if (panel.kind === 'no_active_route') {
    return (
      <section
        role="status"
        aria-live="polite"
        aria-label="Hướng dẫn tạo lộ trình mới"
        className="mb-2 rounded-2xl border border-brand-border bg-surface p-3 text-body shadow-xl backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-ink">
              Chưa có lộ trình đang hiển thị để thêm điểm dừng.
            </p>
            <p className="mt-1 text-muted">
              Hãy chọn các điểm cho chuyến đi mới bằng cách tìm địa điểm, chạm trên bản đồ hoặc mở
              danh sách điểm dừng thủ công.
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Đóng hướng dẫn tạo lộ trình mới"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-2">
          {panel.suggestedPlaceQuery && onChoosePlaceFromNoRoute ? (
            <button
              type="button"
              onClick={onChoosePlaceFromNoRoute}
              className="min-h-11 rounded-xl bg-brand px-3 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              Tìm &ldquo;{panel.suggestedPlaceQuery}&rdquo;
            </button>
          ) : null}
          {onOpenManualPanel ? (
            <button
              type="button"
              onClick={onOpenManualPanel}
              className="min-h-11 rounded-xl border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              Chọn điểm cho chuyến mới
            </button>
          ) : null}
          <button
            type="button"
            onClick={onPickOnMap}
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body font-semibold text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Chạm trên bản đồ
          </button>
        </div>
      </section>
    );
  }

  if (panel.kind === 'ambiguous_intent') {
    return (
      <section
        aria-label="Chọn cách xử lý câu nhập"
        className="mb-2 rounded-2xl border border-brand-border bg-surface p-3 shadow-xl backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-body font-semibold text-ink">
              Bạn muốn tìm địa điểm hay lập lộ trình?
            </p>
            <p className="mt-0.5 truncate text-body text-muted">&ldquo;{panel.rawInput}&rdquo;</p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Đóng lựa chọn"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onChoosePlaceSearch}
            className="min-h-11 rounded-xl border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Tìm địa điểm
          </button>
          <button
            type="button"
            onClick={onChooseRoutePlan}
            className="min-h-11 rounded-xl bg-brand px-3 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Lập lộ trình
          </button>
        </div>
      </section>
    );
  }

  if (panel.kind === 'error') {
    const headline =
      panel.code === 'NETWORK_ERROR'
        ? 'Không thể kết nối đến máy chủ tìm kiếm.'
        : panel.message || 'Không thể tìm địa điểm lúc này.';

    return (
      <section
        role="alert"
        aria-label="Lỗi tìm kiếm địa điểm"
        className="mb-2 rounded-2xl border border-danger-border bg-danger-soft p-3 text-body text-danger shadow-xl backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-danger">{headline}</p>
            <p className="mt-1 text-danger">
              Nội dung bạn đã nhập vẫn được giữ nguyên. Kiểm tra kết nối mạng rồi nhấn Thử lại.
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Đóng thông báo lỗi tìm kiếm"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-danger-border bg-surface text-danger transition hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRetrySearch}
            className="min-h-11 rounded-xl bg-danger px-3.5 text-body font-semibold text-white transition hover:bg-danger-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            Thử lại
          </button>
          <button
            type="button"
            onClick={onEditQuery}
            className="min-h-11 rounded-xl border border-danger-border bg-surface px-3.5 text-body font-semibold text-danger transition hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            Sửa câu tìm kiếm
          </button>
        </div>
      </section>
    );
  }

  if (panel.kind === 'empty') {
    return (
      <section
        aria-label="Không tìm thấy địa điểm"
        className="mb-2 rounded-2xl border border-line bg-surface p-3 text-body shadow-xl backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-ink">
              {panel.landmarkMissing
                ? `Không tìm thấy địa danh tham chiếu cho "${panel.query}" tại TP.HCM.`
                : `Không tìm thấy địa điểm nào cho "${panel.query}" tại TP.HCM.`}
            </p>
            <p className="mt-1 text-muted">
              Bạn có thể sửa lại từ khóa ngắn gọn hơn hoặc chạm trực tiếp trên bản đồ để chọn vị trí.
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Đóng thông báo không có kết quả"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onEditQuery}
            className="min-h-11 rounded-xl border border-line bg-surface-muted px-3 text-body font-semibold text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Sửa câu tìm kiếm
          </button>
          <button
            type="button"
            onClick={onPickOnMap}
            className="min-h-11 rounded-xl border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Chạm trên bản đồ
          </button>
        </div>
      </section>
    );
  }

  const isDirectionsDestination = panel.purpose === 'directions_destination';
  const heading = isDirectionsDestination
    ? `Chọn điểm đích cho "${panel.query}"`
    : panel.mode === 'nearby'
      ? panel.landmarkName
        ? `Địa điểm gần ${panel.landmarkName}`
        : `Kết quả cho "${panel.query}"`
      : panel.isLiveAutocomplete
        ? 'Gợi ý địa điểm'
        : `Chọn địa điểm cho "${panel.query}"`;

  return (
    <section
      aria-label="Danh sách gợi ý địa điểm"
      className="mb-2 max-h-[45dvh] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-2.5 shadow-xl backdrop-blur"
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-ink">{heading}</p>
          <p className="text-body text-muted">
            {isDirectionsDestination
              ? 'Nguồn PostGIS · Chọn điểm đích trước khi lấy vị trí GPS'
              : 'Nguồn PostGIS · Chạm để xem trên bản đồ'}
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Đóng danh sách gợi ý"
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        >
          <CloseIcon />
        </button>
      </div>

      <ul className="space-y-1.5" aria-label="Gợi ý địa điểm">
        {panel.candidates.map((candidate, index) => {
          const categoryLabel = formatPlaceCategoryLabel(candidate.category);
          const confidenceText = formatConfidencePercent(candidate.confidence);
          const candidateKey =
            candidate.id !== null
              ? `${candidate.id}-${candidate.lat}-${candidate.lng}`
              : `${candidate.name}-${candidate.lat}-${candidate.lng}-${index}`;

          return (
            <li key={candidateKey}>
              <button
                type="button"
                onClick={() => onSelectCandidate(candidate)}
                className="flex min-h-11 w-full items-start justify-between gap-2 rounded-xl border border-line bg-surface-muted px-3 py-2 text-left transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body font-semibold text-ink">{candidate.name}</div>
                  {candidate.address ? (
                    <div className="mt-0.5 truncate text-body text-muted">{candidate.address}</div>
                  ) : null}
                  {categoryLabel ? (
                    <div className="mt-0.5 text-body text-muted">{categoryLabel}</div>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5 text-body text-muted">
                  <span className="rounded bg-surface-soft px-1.5 py-0.5 text-muted">
                    {formatSourceLabel(candidate.source)}
                  </span>
                  <span>
                    {candidate.distance_meters !== null
                      ? formatDistanceMeters(candidate.distance_meters)
                      : confidenceText
                        ? `Tin cậy ${confidenceText}`
                        : null}
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
