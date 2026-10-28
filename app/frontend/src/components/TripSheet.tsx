import { useCallback, useState } from 'react';
import { cn } from '../lib/cn';
import {
  formatConfidencePercent,
  formatDistanceMeters,
  formatDurationSeconds,
  formatSourceLabel,
  formatUnresolvedReason,
  getFriendlyErrorGuidance,
} from '../lib/format';
import type { LoadingStage, TripErrorState, TripUiStatus } from '../hooks/usePlanTrip';
import type {
  CoordinateInput,
  ExplicitStopInput,
  MapPickTarget,
  PlaceCandidate,
  TripPlanResponse,
  UnresolvedStopInfo,
} from '../types/trip';
import { ManualPlaceSearch } from './ManualPlaceSearch';

type TripSheetProps = {
  uiStatus: TripUiStatus;
  loadingStage: LoadingStage;
  tripResponse: TripPlanResponse | null;
  draftStops: ExplicitStopInput[];
  resolvedStopSelections: Record<string, ExplicitStopInput>;
  errorState: TripErrorState | null;
  gpsPosition: CoordinateInput | null;
  focusedStopId: string | null;
  isManualPanelOpen: boolean;
  onOpenManualPanel: () => void;
  onCloseManualPanel: () => void;
  onFocusStop: (stopId: string) => void;
  onStartMapPick: (target: MapPickTarget) => void;
  onAddCandidateStop: (candidate: PlaceCandidate) => void;
  onAddGpsStartStop: () => void;
  onRemoveDraftStop: (stopId: string) => void;
  onSetDraftStopRole: (stopId: string, role: 'start' | 'end' | 'middle') => void;
  onSubmitDraftStops: () => void;
  onResolveWithCandidate: (unresolved: UnresolvedStopInfo, candidate: PlaceCandidate) => void;
  onResolveWithGps: (unresolved: UnresolvedStopInfo) => void;
  onRetry: () => void;
  onClearTrip: () => void;
};

type UnresolvedStopCardProps = {
  unresolved: UnresolvedStopInfo;
  selectedReplacement: ExplicitStopInput | undefined;
  gpsPosition: CoordinateInput | null;
  onResolveWithCandidate: (unresolved: UnresolvedStopInfo, candidate: PlaceCandidate) => void;
  onResolveWithGps: (unresolved: UnresolvedStopInfo) => void;
  onStartMapPick: (target: MapPickTarget) => void;
};

function UnresolvedStopCard({
  unresolved,
  selectedReplacement,
  gpsPosition,
  onResolveWithCandidate,
  onResolveWithGps,
  onStartMapPick,
}: UnresolvedStopCardProps) {
  const needsLocationShortcut =
    unresolved.reason === 'missing_current_location' ||
    unresolved.reason === 'missing_start_location';

  return (
    <div className="rounded-xl border border-warning-border bg-surface-muted p-3 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-warning-soft px-1.5 py-0.5 text-body font-semibold text-warning">
              {formatUnresolvedReason(unresolved.reason)}
            </span>
            {unresolved.is_start ? (
              <span className="rounded bg-brand-soft px-1.5 py-0.5 text-body font-medium text-brand">
                Điểm đầu
              </span>
            ) : null}
            {unresolved.is_end ? (
              <span className="rounded bg-danger-soft px-1.5 py-0.5 text-body font-medium text-danger">
                Điểm cuối
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-body font-semibold text-ink">{unresolved.original_query}</p>
          <p className="mt-0.5 text-body text-muted">{unresolved.message}</p>
        </div>

        {selectedReplacement ? (
          <span className="shrink-0 rounded-md bg-brand-soft px-2 py-1 text-body font-semibold text-brand">
            Đã chọn
          </span>
        ) : null}
      </div>

      {selectedReplacement ? (
        <div className="rounded-lg border border-brand-border bg-brand-soft px-3 py-2 text-body text-brand">
          Đã chọn: <span className="font-semibold">{selectedReplacement.label}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() =>
            onStartMapPick({
              kind: 'unresolved',
              stopId: unresolved.stop_id,
              labelHint: unresolved.original_query,
            })
          }
          className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        >
          Chọn trên bản đồ
        </button>

        {needsLocationShortcut || gpsPosition ? (
          <button
            type="button"
            onClick={() => onResolveWithGps(unresolved)}
            className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            {gpsPosition ? 'Dùng vị trí GPS hiện tại' : 'Bật GPS để dùng làm vị trí'}
          </button>
        ) : null}
      </div>

      {unresolved.candidates.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-body font-medium uppercase tracking-wider text-muted">
            Gợi ý gần nhất
          </p>
          <ul className="space-y-1.5">
            {unresolved.candidates.map((candidate, index) => {
              const confidenceText = formatConfidencePercent(candidate.confidence);
              const key =
                candidate.id !== null
                  ? `${candidate.id}-${candidate.lat}-${candidate.lng}`
                  : `${candidate.name}-${index}`;
              return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => onResolveWithCandidate(unresolved, candidate)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left text-body transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink">{candidate.name}</div>
                      {candidate.address ? (
                        <div className="truncate text-body text-muted">
                          {candidate.address}
                        </div>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-body text-muted">
                      {confidenceText ?? formatSourceLabel(candidate.source)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="border-t border-line pt-2">
        <p className="mb-1.5 text-body font-medium text-muted">
          Hoặc tìm địa điểm khác trong dữ liệu PostGIS
        </p>
        <ManualPlaceSearch
          initialQuery={
            needsLocationShortcut ? '' : unresolved.original_query
          }
          placeholder="Nhập lại tên địa điểm tại TP.HCM..."
          submitLabel="Tìm"
          onSelectCandidate={(candidate) => onResolveWithCandidate(unresolved, candidate)}
          onRequestMapPick={() =>
            onStartMapPick({
              kind: 'unresolved',
              stopId: unresolved.stop_id,
              labelHint: unresolved.original_query,
            })
          }
        />
      </div>
    </div>
  );
}

export function TripSheet({
  uiStatus,
  loadingStage,
  tripResponse,
  draftStops,
  resolvedStopSelections,
  errorState,
  gpsPosition,
  focusedStopId,
  isManualPanelOpen,
  onOpenManualPanel,
  onCloseManualPanel,
  onFocusStop,
  onStartMapPick,
  onAddCandidateStop,
  onAddGpsStartStop,
  onRemoveDraftStop,
  onSetDraftStopRole,
  onSubmitDraftStops,
  onResolveWithCandidate,
  onResolveWithGps,
  onRetry,
  onClearTrip,
}: TripSheetProps) {
  const [isMobileExpanded, setIsMobileExpanded] = useState(true);

  const handleToggleSheet = useCallback((): void => {
    setIsMobileExpanded((prev) => !prev);
  }, []);

  const showPlannedView =
    uiStatus === 'planned' && tripResponse !== null && !isManualPanelOpen;
  const showDisambiguationView =
    uiStatus === 'needs_disambiguation' && tripResponse !== null && !isManualPanelOpen;
  const showManualView =
    isManualPanelOpen || (uiStatus === 'idle' && draftStops.length > 0);
  const showEmptyView =
    uiStatus === 'idle' && draftStops.length === 0 && !isManualPanelOpen;

  const isFallbackRouting =
    showPlannedView && tripResponse?.routing_mode === 'fallback_haversine';

  const summaryTitle = showPlannedView
    ? `${formatDistanceMeters(tripResponse.total_distance_meters)} · ${formatDurationSeconds(tripResponse.total_duration_seconds)}`
    : showDisambiguationView
      ? `Cần xác nhận ${tripResponse.unresolved_stops.length} điểm dừng`
      : uiStatus === 'loading'
        ? 'Đang xử lý lộ trình...'
        : uiStatus === 'error'
          ? 'Không thể lập lộ trình'
          : draftStops.length > 0
            ? `Danh sách thủ công (${draftStops.length} điểm)`
            : 'Chọn điểm dừng hoặc tìm kiếm';

  const friendlyError = errorState
    ? getFriendlyErrorGuidance(errorState.code, errorState.message)
    : null;

  return (
    <aside
      aria-label="Chi tiết lộ trình"
      className={cn(
        'pointer-events-auto flex flex-col rounded-t-2xl border border-line bg-surface shadow-lg backdrop-blur md:rounded-2xl',
        'max-h-[58dvh] md:max-h-full',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-ink">{summaryTitle}</p>
          {showPlannedView ? (
            <p className="text-body text-muted">
              {tripResponse.stops.length} điểm dừng ·{' '}
              {tripResponse.routing_mode === 'fallback_haversine'
                ? 'Ước tính đường chim bay'
                : 'Tối ưu theo đường bộ OSRM'}
            </p>
          ) : null}
        </div>

        <button
          type="button"
          onClick={handleToggleSheet}
          aria-expanded={isMobileExpanded}
          className="min-h-11 shrink-0 rounded-lg border border-line bg-surface-soft px-3 text-body font-semibold text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring md:hidden"
        >
          {isMobileExpanded ? 'Thu gọn' : 'Mở rộng'}
        </button>
      </div>

      <div
        className={cn(
          'overflow-y-auto px-4 py-3 space-y-3',
          isMobileExpanded ? 'block' : 'hidden md:block',
        )}
      >
        {friendlyError ? (
          <div
            role="alert"
            className="rounded-xl border border-danger-border bg-danger-soft p-3 text-body text-danger space-y-2"
          >
            <div>
              <p className="text-body font-semibold text-danger">{friendlyError.headline}</p>
              <p className="mt-1 text-danger">{friendlyError.actionHint}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onRetry}
                className="min-h-11 rounded-lg bg-danger px-3.5 text-body font-semibold text-white hover:bg-danger-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
              >
                Thử lại
              </button>
              {friendlyError.suggestManualSearch ? (
                <button
                  type="button"
                  onClick={onOpenManualPanel}
                  className="min-h-11 rounded-lg border border-danger-border bg-danger-soft px-3.5 text-body font-semibold text-danger hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
                >
                  Tìm điểm thủ công
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {isFallbackRouting ? (
          <div
            role="status"
            className="rounded-xl border border-warning-border bg-warning-soft p-3 text-body text-warning"
          >
            <p className="font-semibold text-warning">
              Chế độ dự phòng: Ước tính đường thẳng (Haversine)
            </p>
            <p className="mt-1 text-warning">
              Dịch vụ chỉ đường OSRM tạm thời không phản hồi. Thứ tự điểm dừng và khoảng cách dưới
              đây là ước tính đường chim bay, không phải lộ trình theo mặt đường thực tế.
            </p>
          </div>
        ) : null}

        {uiStatus === 'loading' && (loadingStage === 'parsing' || loadingStage === 'optimizing') ? (
          <div className="space-y-2.5" aria-live="polite">
            <div className="flex items-center justify-between text-body text-muted">
              <span className="font-medium text-brand">
                {loadingStage === 'parsing'
                  ? 'Đang phân tích điểm dừng và tìm tọa độ PostGIS...'
                  : 'Đang tối ưu thứ tự điểm dừng và tính tuyến đường...'}
              </span>
            </div>
            <div className="space-y-2">
              <div className="h-14 animate-pulse rounded-xl bg-surface-soft" />
              <div className="h-14 animate-pulse rounded-xl bg-surface-soft" />
              <div className="h-14 animate-pulse rounded-xl bg-surface-soft" />
            </div>
          </div>
        ) : null}

        {showDisambiguationView ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-warning-border bg-warning-soft p-3 text-body text-warning">
              <p className="font-semibold text-warning">
                Cần xác nhận địa điểm chính xác trước khi vẽ tuyến đường
              </p>
              <p className="mt-1 text-warning">
                Đã xác định {tripResponse.resolved_stops.length} điểm. Chọn một gợi ý hoặc chạm lên
                bản đồ cho các điểm còn thiếu bên dưới.
              </p>
            </div>

            {tripResponse.unresolved_stops.map((unresolved) => (
              <UnresolvedStopCard
                key={unresolved.stop_id}
                unresolved={unresolved}
                selectedReplacement={resolvedStopSelections[unresolved.stop_id]}
                gpsPosition={gpsPosition}
                onResolveWithCandidate={onResolveWithCandidate}
                onResolveWithGps={onResolveWithGps}
                onStartMapPick={onStartMapPick}
              />
            ))}
          </div>
        ) : null}

        {showPlannedView ? (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-line bg-surface-muted p-2.5">
                <div className="text-body text-muted">Tổng quãng đường</div>
                <div className="mt-0.5 text-body font-bold text-ink">
                  {formatDistanceMeters(tripResponse.total_distance_meters)}
                </div>
              </div>
              <div className="rounded-xl border border-line bg-surface-muted p-2.5">
                <div className="text-body text-muted">Thời gian ước tính</div>
                <div className="mt-0.5 text-body font-bold text-ink">
                  {formatDurationSeconds(tripResponse.total_duration_seconds)}
                </div>
              </div>
              <div className="rounded-xl border border-line bg-surface-muted p-2.5">
                <div className="text-body text-muted">Số điểm dừng</div>
                <div className="mt-0.5 text-body font-bold text-ink">
                  {tripResponse.stops.length} điểm
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-body">
              <span
                className={cn(
                  'rounded-md border px-2 py-0.5 font-semibold',
                  tripResponse.routing_mode === 'fallback_haversine'
                    ? 'border-warning-border bg-warning-soft text-warning'
                    : 'border-brand-border bg-brand-soft text-brand',
                )}
              >
                {tripResponse.routing_mode === 'fallback_haversine'
                  ? 'Fallback Haversine'
                  : 'OSRM'}
              </span>
              <span className="rounded-md border border-line bg-surface-soft px-2 py-0.5 text-ink">
                {tripResponse.cache_hit ? 'Cache hit' : 'Live'}
              </span>
              <span className="rounded-md border border-line bg-surface-soft px-2 py-0.5 text-muted">
                {Math.round(tripResponse.duration_ms)} ms
              </span>
              {tripResponse.llm_provider ? (
                <span className="rounded-md border border-line bg-surface-soft px-2 py-0.5 text-muted">
                  AI: {tripResponse.llm_provider}
                </span>
              ) : null}
            </div>

            <ol className="space-y-2" aria-label="Thứ tự các điểm dừng">
              {tripResponse.stops.map((stop) => {
                const confidenceText = formatConfidencePercent(stop.confidence);
                const isFocused = focusedStopId === stop.id;
                return (
                  <li key={stop.id}>
                    <button
                      type="button"
                      onClick={() => onFocusStop(stop.id)}
                      className={cn(
                        'flex min-h-11 w-full items-start gap-3 rounded-xl border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
                        isFocused
                          ? 'border-brand-border bg-surface-soft'
                          : 'border-line bg-surface-muted hover:border-line hover:bg-surface-hover',
                      )}
                    >
                      <span
                        className={cn(
                          'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-body font-bold text-white',
                          stop.is_start
                            ? 'bg-brand'
                            : stop.is_end
                              ? 'bg-danger'
                              : 'bg-brand',
                        )}
                      >
                        {stop.order_index}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-body font-semibold text-ink">
                            {stop.label}
                          </span>
                          {stop.is_start ? (
                            <span className="rounded bg-brand-soft px-1.5 py-0.5 text-body font-semibold text-brand">
                              Xuất phát
                            </span>
                          ) : null}
                          {stop.is_end ? (
                            <span className="rounded bg-danger-soft px-1.5 py-0.5 text-body font-semibold text-danger">
                              Kết thúc
                            </span>
                          ) : null}
                        </div>
                        {stop.address ? (
                          <p className="mt-0.5 truncate text-body text-muted">{stop.address}</p>
                        ) : null}
                        <p className="mt-1 text-body text-muted">
                          {formatSourceLabel(stop.source)}
                          {confidenceText ? ` · Tin cậy ${confidenceText}` : null}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={onOpenManualPanel}
                className="min-h-11 flex-1 rounded-lg border border-line bg-surface-soft px-3 text-body font-semibold text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Chỉnh sửa điểm dừng
              </button>
              <button
                type="button"
                onClick={onClearTrip}
                className="min-h-11 rounded-lg border border-line bg-surface-muted px-3 text-body font-semibold text-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Xóa
              </button>
            </div>
          </div>
        ) : null}

        {showManualView ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-body font-medium text-muted">
                Thêm điểm bằng tìm kiếm PostGIS hoặc chạm trên bản đồ (2 - 15 điểm)
              </p>
              {tripResponse?.status === 'planned' ? (
                <button
                  type="button"
                  onClick={onCloseManualPanel}
                  className="min-h-11 shrink-0 rounded-lg border border-line bg-surface-soft px-2.5 text-body font-medium text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
                >
                  Xem lộ trình
                </button>
              ) : null}
            </div>

            <ManualPlaceSearch
              onSelectCandidate={onAddCandidateStop}
              onRequestMapPick={() => onStartMapPick({ kind: 'manual' })}
            />

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onStartMapPick({ kind: 'manual' })}
                className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Chọn điểm trên bản đồ
              </button>
              <button
                type="button"
                onClick={onAddGpsStartStop}
                className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Thêm GPS làm điểm đầu
              </button>
            </div>

            {draftStops.length > 0 ? (
              <div className="space-y-2">
                <ul className="space-y-1.5" aria-label="Danh sách điểm dừng thủ công">
                  {draftStops.map((stop, index) => {
                    const stopKey = stop.id ?? `draft-${index}`;
                    return (
                      <li
                        key={stopKey}
                        className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-muted px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => stop.id && onFocusStop(stop.id)}
                          className="min-w-0 flex-1 text-left focus-visible:outline-none"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-body font-bold text-muted">{index + 1}.</span>
                            <span className="truncate text-body font-medium text-ink">
                              {stop.label ?? 'Điểm dừng'}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-1.5 text-body text-muted">
                            {stop.is_start ? (
                              <span className="text-brand">Xuất phát</span>
                            ) : null}
                            {stop.is_end ? <span className="text-danger">Kết thúc</span> : null}
                            {stop.source ? <span>{formatSourceLabel(stop.source)}</span> : null}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {stop.id && !stop.is_start ? (
                            <button
                              type="button"
                              onClick={() => stop.id && onSetDraftStopRole(stop.id, 'start')}
                              className="min-h-11 rounded border border-line px-2 text-body font-medium text-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
                            >
                              Đặt đầu
                            </button>
                          ) : null}
                          {stop.id ? (
                            <button
                              type="button"
                              onClick={() =>
                                stop.id &&
                                onSetDraftStopRole(stop.id, stop.is_end ? 'middle' : 'end')
                              }
                              className={cn(
                                'min-h-11 rounded border px-2 text-body font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger',
                                stop.is_end
                                  ? 'border-danger-border bg-danger-soft text-danger'
                                  : 'border-line text-muted hover:bg-surface-hover',
                              )}
                            >
                              {stop.is_end ? 'Bỏ cuối' : 'Đặt cuối'}
                            </button>
                          ) : null}
                          {stop.id ? (
                            <button
                              type="button"
                              onClick={() => stop.id && onRemoveDraftStop(stop.id)}
                              aria-label={`Xóa ${stop.label ?? 'điểm dừng'}`}
                              className="min-h-11 rounded border border-line px-2.5 text-body font-medium text-muted hover:border-danger-border hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
                            >
                              Xóa
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <button
                  type="button"
                  onClick={onSubmitDraftStops}
                  disabled={draftStops.length < 2 || uiStatus === 'loading'}
                  className="min-h-12 w-full rounded-xl bg-brand px-4 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {draftStops.length < 2
                    ? `Cần thêm ít nhất ${2 - draftStops.length} điểm nữa`
                    : `Tối ưu lộ trình (${draftStops.length} điểm)`}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {showEmptyView ? (
          <div className="space-y-2.5 text-body text-muted">
            <p className="font-medium text-ink">
              Nhập hành trình bằng tiếng Việt hoặc tìm điểm dừng thủ công tại TP.HCM.
            </p>
            <p className="text-muted">
              Hỗ trợ tìm địa chỉ cụ thể, danh mục gần địa danh (ví dụ: quán cà phê gần Nhà thờ Đức
              Bà), và dùng GPS làm điểm xuất phát.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onOpenManualPanel}
                className="min-h-11 rounded-lg border border-line bg-surface-soft px-3 text-body font-semibold text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Tìm điểm thủ công (PostGIS)
              </button>
              <button
                type="button"
                onClick={() => onStartMapPick({ kind: 'manual' })}
                className="min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Chọn điểm trên bản đồ
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
