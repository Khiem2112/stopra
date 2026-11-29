import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties, JSX } from 'react';
import { cn } from '../lib/cn';
import {
  formatDistanceMeters,
  formatDurationSeconds,
  formatUnresolvedReason,
  getFriendlyErrorGuidance,
} from '../lib/format';
import type {
  AddStopPendingState,
  LoadingStage,
  TripErrorState,
  TripUiStatus,
} from '../hooks/usePlanTrip';
import type {
  CoordinateInput,
  ExplicitStopInput,
  MapPickTarget,
  PlaceCandidate,
  TripPlanResponse,
  UnresolvedStopInfo,
} from '../types/trip';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  EndStopIcon,
  GripVerticalIcon,
  StartStopIcon,
  TrashIcon,
} from './Icons';
import { ManualPlaceSearch } from './ManualPlaceSearch';

type TripSheetProps = {
  uiStatus: TripUiStatus;
  loadingStage: LoadingStage;
  tripResponse: TripPlanResponse | null;
  draftStops: ExplicitStopInput[];
  resolvedStopSelections: Record<string, ExplicitStopInput>;
  errorState: TripErrorState | null;
  addStopState?: AddStopPendingState;
  gpsPosition: CoordinateInput | null;
  focusedStopId: string | null;
  isManualPanelOpen: boolean;
  isDetailOpen: boolean;
  onOpenDetail: () => void;
  onCloseDetail: () => void;
  onOpenManualPanel: () => void;
  onCloseManualPanel: () => void;
  onFocusStop: (stopId: string) => void;
  onStartMapPick: (target: MapPickTarget) => void;
  onAddCandidateStop: (candidate: PlaceCandidate) => void;
  onRemoveDraftStop: (stopId: string) => void;
  onSetDraftStopRole: (stopId: string, role: 'start' | 'end' | 'middle') => void;
  onReorderDraftStops: (fromIndex: number, toIndex: number) => void;
  onSubmitDraftStops: () => void;
  onResolveWithCandidate: (unresolved: UnresolvedStopInfo, candidate: PlaceCandidate) => void;
  onResolveWithGps: (unresolved: UnresolvedStopInfo) => void;
  onResolveAddStopWithCandidate?: (candidate: PlaceCandidate) => void;
  onSelectAddStopPlacementOption?: (insertIndex: number) => void;
  onRetryAddStop?: () => void;
  onDismissAddStopState?: () => void;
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
}: UnresolvedStopCardProps): JSX.Element {
  const needsLocationShortcut =
    unresolved.reason === 'missing_current_location' ||
    unresolved.reason === 'missing_start_location';

  return (
    <div className="space-y-2.5 rounded-xl border border-warning-border bg-surface-muted p-3">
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
                    {candidate.distance_meters !== null ? (
                      <span className="shrink-0 text-body text-muted">
                        {formatDistanceMeters(candidate.distance_meters)}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="border-t border-line pt-2">
        <p className="mb-1.5 text-body font-medium text-muted">
          Hoặc tìm địa điểm khác
        </p>
        <ManualPlaceSearch
          initialQuery={needsLocationShortcut ? '' : unresolved.original_query}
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

type AddStopStatusCardProps = {
  addStopState: AddStopPendingState;
  onResolveCandidate?: (candidate: PlaceCandidate) => void;
  onSelectPlacementOption?: (insertIndex: number) => void;
  onStartMapPick: (target: MapPickTarget) => void;
  onOpenManualPanel: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
};

function AddStopStatusCard({
  addStopState,
  onResolveCandidate,
  onSelectPlacementOption,
  onStartMapPick,
  onOpenManualPanel,
  onRetry,
  onDismiss,
}: AddStopStatusCardProps): JSX.Element | null {
  if (addStopState.kind === 'idle') {
    return null;
  }

  if (addStopState.kind === 'loading') {
    return (
      <section
        role="status"
        aria-live="polite"
        aria-label="Đang thêm điểm vào lộ trình"
        className="pointer-events-auto rounded-2xl border border-brand-border bg-surface px-3.5 py-2.5 text-body text-brand shadow-lg backdrop-blur"
      >
        <p className="font-medium">{addStopState.label}</p>
        <p className="mt-0.5 text-muted">Lộ trình hiện tại vẫn được giữ nguyên trong lúc xử lý.</p>
      </section>
    );
  }

  if (addStopState.kind === 'needs_placement_clarification') {
    const info = addStopState.placementClarification;
    return (
      <section
        role="status"
        aria-live="polite"
        aria-label="Cần làm rõ vị trí chèn điểm dừng"
        className="pointer-events-auto max-h-[45dvh] space-y-2.5 overflow-y-auto rounded-2xl border border-warning-border bg-surface p-3 text-body shadow-lg backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="rounded bg-warning-soft px-1.5 py-0.5 text-body font-semibold text-warning">
              Cần làm rõ vị trí chèn
            </span>
            <p className="mt-1 font-semibold text-ink">{info.message}</p>
            <p className="mt-0.5 text-muted">
              Lộ trình hiện tại vẫn được giữ nguyên. Chọn một vị trí chèn hợp lệ bên dưới:
            </p>
          </div>
          {onDismiss ? (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Đóng làm rõ vị trí chèn"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>

        <ul className="space-y-1.5" aria-label="Vị trí chèn hợp lệ">
          {info.options.map((option) => (
            <li key={option.insert_index}>
              <button
                type="button"
                onClick={() => onSelectPlacementOption?.(option.insert_index)}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface-muted px-3 py-2 text-left text-body font-medium text-ink transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                <span className="min-w-0 flex-1">{option.label}</span>
                <span className="shrink-0 text-brand">Chèn tại đây</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (addStopState.kind === 'needs_disambiguation') {
    const unresolved = addStopState.unresolvedStop;
    return (
      <section
        role="status"
        aria-live="polite"
        aria-label="Cần xác nhận điểm dừng mới"
        className="pointer-events-auto max-h-[48dvh] space-y-2.5 overflow-y-auto rounded-2xl border border-warning-border bg-surface p-3 text-body shadow-lg backdrop-blur"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="rounded bg-warning-soft px-1.5 py-0.5 text-body font-semibold text-warning">
              {formatUnresolvedReason(unresolved.reason)}
            </span>
            <p className="mt-1 font-semibold text-ink">{unresolved.original_query}</p>
            <p className="mt-0.5 text-muted">{unresolved.message}</p>
          </div>
          {onDismiss ? (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Đóng xác nhận điểm dừng mới"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              onStartMapPick({
                kind: 'add_stop_pin',
                labelHint: unresolved.original_query,
                insertIndex: addStopState.insertedIndex,
              })
            }
            className="min-h-11 rounded-xl border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Chọn ghim trên bản đồ
          </button>
        </div>

        {unresolved.candidates.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-body font-medium uppercase tracking-wider text-muted">
              Gợi ý gần nhất
            </p>
            <ul className="space-y-1.5" aria-label="Gợi ý điểm dừng mới">
              {unresolved.candidates.map((candidate, index) => {
                const key =
                  candidate.id !== null
                    ? `${candidate.id}-${candidate.lat}-${candidate.lng}`
                    : `${candidate.name}-${index}`;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => onResolveCandidate?.(candidate)}
                      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface-muted px-3 py-2 text-left text-body transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-ink">{candidate.name}</div>
                        {candidate.address ? (
                          <div className="truncate text-body text-muted">{candidate.address}</div>
                        ) : null}
                      </div>
                      {candidate.distance_meters !== null ? (
                        <span className="shrink-0 text-body text-muted">
                          {formatDistanceMeters(candidate.distance_meters)}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <div className="border-t border-line pt-2">
          <p className="mb-1.5 text-body font-medium text-muted">
            Hoặc tìm địa điểm khác
          </p>
          <ManualPlaceSearch
            initialQuery={unresolved.original_query}
            placeholder="Nhập tên địa điểm để thêm vào lộ trình..."
            submitLabel="Tìm"
            onSelectCandidate={(candidate) => onResolveCandidate?.(candidate)}
            onRequestMapPick={() =>
              onStartMapPick({
                kind: 'add_stop_pin',
                labelHint: unresolved.original_query,
                insertIndex: addStopState.insertedIndex,
              })
            }
          />
        </div>
      </section>
    );
  }

  const friendlyError = getFriendlyErrorGuidance(addStopState.code, addStopState.message);
  return (
    <section
      role="alert"
      aria-label="Lỗi thêm điểm vào lộ trình"
      className="pointer-events-auto space-y-2 rounded-2xl border border-danger-border bg-danger-soft p-3 text-body text-danger shadow-lg backdrop-blur"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-danger">{friendlyError.headline}</p>
          <p className="mt-1 text-danger">
            Lộ trình hiện tại và câu nhập vẫn được giữ nguyên. {friendlyError.actionHint}
          </p>
        </div>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Đóng thông báo lỗi thêm điểm"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-danger-border bg-surface text-danger transition hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            <CloseIcon />
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {addStopState.canRetry && onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-xl bg-danger px-3.5 text-body font-semibold text-white transition hover:bg-danger-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            Thử lại
          </button>
        ) : null}
        {friendlyError.suggestManualSearch ? (
          <button
            type="button"
            onClick={onOpenManualPanel}
            className="min-h-11 rounded-xl border border-danger-border bg-surface px-3.5 text-body font-semibold text-danger transition hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            Tìm điểm thủ công
          </button>
        ) : null}
      </div>
    </section>
  );
}

type SortableDraftStopItemProps = {
  id: string;
  stop: ExplicitStopInput;
  index: number;
  canDrag: boolean;
  onFocusStop: (stopId: string) => void;
  onSetDraftStopRole: (stopId: string, role: 'start' | 'end' | 'middle') => void;
  onRemoveDraftStop: (stopId: string) => void;
};

function SortableDraftStopItem({
  id,
  stop,
  index,
  canDrag,
  onFocusStop,
  onSetDraftStopRole,
  onRemoveDraftStop,
}: SortableDraftStopItemProps): JSX.Element {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
    disabled: !canDrag,
  });

  const stopLabel = stop.label ?? 'Điểm dừng';
  const itemStyle: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={itemStyle}
      className={cn(
        'flex items-center justify-between gap-1.5 rounded-xl border px-2 py-1.5',
        isDragging
          ? 'relative z-10 border-brand-border bg-surface shadow-md ring-2 ring-brand-ring'
          : 'border-line bg-surface-muted',
      )}
    >
      {canDrag ? (
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          type="button"
          aria-label={`Kéo thả để đổi thứ tự ${stopLabel}`}
          title="Kéo thả để đổi thứ tự"
          className="flex min-h-10 min-w-10 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted transition hover:bg-surface-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring active:cursor-grabbing"
        >
          <GripVerticalIcon />
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => stop.id && onFocusStop(stop.id)}
        className="min-w-0 flex-1 py-1 text-left focus-visible:outline-none"
      >
        <div className="flex items-center gap-1.5">
          <span className="text-body font-bold text-muted">{index + 1}.</span>
          <span className="truncate text-body font-medium text-ink">{stopLabel}</span>
        </div>
        {stop.is_start || stop.is_end ? (
          <div className="mt-0.5 flex flex-wrap gap-1.5 text-body text-muted">
            {stop.is_start ? <span className="text-brand">Xuất phát</span> : null}
            {stop.is_end ? <span className="text-danger">Kết thúc</span> : null}
          </div>
        ) : null}
      </button>

      <div className="flex shrink-0 items-center gap-1">
        {stop.id && !stop.is_start ? (
          <button
            type="button"
            onClick={() => stop.id && onSetDraftStopRole(stop.id, 'start')}
            aria-label={`Đặt ${stopLabel} làm điểm xuất phát`}
            title="Đặt làm điểm xuất phát"
            className="flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-line bg-surface text-muted transition hover:border-brand-border hover:bg-brand-soft hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            <StartStopIcon />
          </button>
        ) : null}
        {stop.id ? (
          <button
            type="button"
            onClick={() =>
              stop.id && onSetDraftStopRole(stop.id, stop.is_end ? 'middle' : 'end')
            }
            aria-label={
              stop.is_end
                ? `Bỏ ghim điểm kết thúc ${stopLabel}`
                : `Đặt ${stopLabel} làm điểm kết thúc`
            }
            aria-pressed={Boolean(stop.is_end)}
            title={stop.is_end ? 'Bỏ ghim điểm kết thúc' : 'Đặt làm điểm kết thúc'}
            className={cn(
              'flex min-h-10 min-w-10 items-center justify-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger',
              stop.is_end
                ? 'border-danger-border bg-danger-soft text-danger hover:bg-danger-soft-hover'
                : 'border-line bg-surface text-muted hover:border-danger-border hover:bg-surface-hover hover:text-danger',
            )}
          >
            <EndStopIcon />
          </button>
        ) : null}
        {stop.id ? (
          <button
            type="button"
            onClick={() => stop.id && onRemoveDraftStop(stop.id)}
            aria-label={`Xóa ${stopLabel}`}
            title="Xóa điểm dừng"
            className="flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-line bg-surface text-muted transition hover:border-danger-border hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            <TrashIcon />
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function TripSheet({
  uiStatus,
  loadingStage,
  tripResponse,
  draftStops,
  resolvedStopSelections,
  errorState,
  addStopState = { kind: 'idle' },
  gpsPosition,
  focusedStopId,
  isManualPanelOpen,
  isDetailOpen,
  onOpenDetail,
  onCloseDetail,
  onOpenManualPanel,
  onCloseManualPanel,
  onFocusStop,
  onStartMapPick,
  onAddCandidateStop,
  onRemoveDraftStop,
  onSetDraftStopRole,
  onReorderDraftStops,
  onSubmitDraftStops,
  onResolveWithCandidate,
  onResolveWithGps,
  onResolveAddStopWithCandidate,
  onSelectAddStopPlacementOption,
  onRetryAddStop,
  onDismissAddStopState,
  onRetry,
  onClearTrip,
}: TripSheetProps): JSX.Element | null {
  const [isActionSheetCollapsed, setIsActionSheetCollapsed] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 4 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const draftStopIds = useMemo(
    () => draftStops.map((stop, index) => stop.id ?? `draft-${index}`),
    [draftStops],
  );

  useEffect(() => {
    if (
      isManualPanelOpen ||
      uiStatus === 'needs_disambiguation' ||
      uiStatus === 'error' ||
      uiStatus === 'loading'
    ) {
      setIsActionSheetCollapsed(false);
    }
  }, [isManualPanelOpen, uiStatus]);

  const handleToggleCollapse = useCallback((): void => {
    setIsActionSheetCollapsed((prev) => !prev);
  }, []);

  const handleDraftDragEnd = useCallback(
    (event: DragEndEvent): void => {
      const { active, over } = event;
      if (!over || active.id === over.id) {
        return;
      }
      const fromIndex = draftStopIds.indexOf(String(active.id));
      const toIndex = draftStopIds.indexOf(String(over.id));
      if (fromIndex !== -1 && toIndex !== -1) {
        onReorderDraftStops(fromIndex, toIndex);
      }
    },
    [draftStopIds, onReorderDraftStops],
  );

  const showPlannedView =
    uiStatus === 'planned' && tripResponse !== null && !isManualPanelOpen;
  const showDisambiguationView =
    uiStatus === 'needs_disambiguation' && tripResponse !== null && !isManualPanelOpen;
  const showErrorView = uiStatus === 'error' && errorState !== null && !isManualPanelOpen;
  const showLoadingView =
    uiStatus === 'loading' && (loadingStage === 'parsing' || loadingStage === 'optimizing');
  const showManualView = isManualPanelOpen;
  const showDraftSummaryOnly =
    !isManualPanelOpen && uiStatus === 'idle' && draftStops.length > 0;

  if (
    !showPlannedView &&
    !showDisambiguationView &&
    !showErrorView &&
    !showLoadingView &&
    !showManualView &&
    !showDraftSummaryOnly
  ) {
    return null;
  }

  if (showDraftSummaryOnly) {
    return (
      <section
        aria-label="Tóm tắt danh sách điểm dừng"
        className="pointer-events-auto flex items-center justify-between gap-2 rounded-2xl border border-line bg-surface px-3.5 py-2.5 shadow-lg backdrop-blur"
      >
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-ink">
            Danh sách thủ công ({draftStops.length} điểm)
          </p>
          <p className="text-body text-muted">Mở để tiếp tục thêm điểm hoặc tối ưu lộ trình</p>
        </div>
        <button
          type="button"
          onClick={onOpenManualPanel}
          className="min-h-11 shrink-0 rounded-xl bg-brand px-3 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        >
          Mở danh sách
        </button>
      </section>
    );
  }

  if (showPlannedView && !isDetailOpen) {
    const isFallback = tripResponse.routing_mode === 'fallback_haversine';
    const hasAddStopNotice = addStopState.kind !== 'idle';
    return (
      <div className="pointer-events-none flex flex-col gap-2">
        {hasAddStopNotice ? (
          <AddStopStatusCard
            addStopState={addStopState}
            onResolveCandidate={onResolveAddStopWithCandidate}
            onSelectPlacementOption={onSelectAddStopPlacementOption}
            onStartMapPick={onStartMapPick}
            onOpenManualPanel={onOpenManualPanel}
            onRetry={onRetryAddStop}
            onDismiss={onDismissAddStopState}
          />
        ) : null}

        <section
          aria-label="Tóm tắt lộ trình"
          className="pointer-events-auto rounded-2xl border border-line bg-surface px-3.5 py-2.5 shadow-lg backdrop-blur"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-body font-semibold text-ink">
                {tripResponse.stops.length} điểm dừng ·{' '}
                {formatDistanceMeters(tripResponse.total_distance_meters)} ·{' '}
                {formatDurationSeconds(tripResponse.total_duration_seconds)}
              </p>
              {isFallback ? (
                <p className="mt-0.5 text-body font-medium text-warning">
                  Lộ trình ước tính (đường chim bay)
                </p>
              ) : (
                <p className="mt-0.5 text-body text-muted">Lộ trình theo đường bộ</p>
              )}
            </div>

            <button
              type="button"
              onClick={onOpenDetail}
              className="min-h-11 shrink-0 rounded-xl border border-brand-border bg-brand-soft px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              Xem chi tiết
            </button>
          </div>
        </section>
      </div>
    );
  }

  const isFallbackRouting =
    showPlannedView && tripResponse.routing_mode === 'fallback_haversine';

  const summaryTitle = showPlannedView
    ? `${tripResponse.stops.length} điểm dừng · ${formatDistanceMeters(tripResponse.total_distance_meters)} · ${formatDurationSeconds(tripResponse.total_duration_seconds)}`
    : showDisambiguationView
      ? `Cần xác nhận ${tripResponse.unresolved_stops.length} điểm dừng`
      : showLoadingView
        ? 'Đang xử lý lộ trình...'
        : showErrorView
          ? 'Không thể lập lộ trình'
          : `Tìm điểm thủ công (${draftStops.length} điểm)`;

  const friendlyError = errorState
    ? getFriendlyErrorGuidance(errorState.code, errorState.message)
    : null;

  const isBodyVisible = showPlannedView || !isActionSheetCollapsed;

  return (
    <aside
      aria-label="Chi tiết lộ trình"
      className={cn(
        'pointer-events-auto flex flex-col rounded-2xl border border-line bg-surface shadow-lg backdrop-blur',
        'max-h-[58dvh] md:max-h-[70dvh]',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2">
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-ink">{summaryTitle}</p>
          {showPlannedView ? (
            <p className="text-body text-muted">
              {isFallbackRouting
                ? 'Lộ trình ước tính · Đường chim bay'
                : 'Lộ trình theo đường bộ'}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showPlannedView ? (
            <button
              type="button"
              onClick={onCloseDetail}
              aria-label="Thu gọn chi tiết lộ trình"
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              <ChevronDownIcon />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleCollapse}
              aria-expanded={!isActionSheetCollapsed}
              aria-label={isActionSheetCollapsed ? 'Mở rộng bảng điểm dừng' : 'Thu gọn bảng điểm dừng'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              {isActionSheetCollapsed ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </button>
          )}

          {showManualView ? (
            <button
              type="button"
              onClick={onCloseManualPanel}
              aria-label="Đóng bảng điểm dừng"
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>
      </div>

      {isBodyVisible ? (
        <div className="space-y-3 overflow-y-auto px-3.5 py-3">
          {showPlannedView && addStopState.kind !== 'idle' ? (
            <AddStopStatusCard
              addStopState={addStopState}
              onResolveCandidate={onResolveAddStopWithCandidate}
              onSelectPlacementOption={onSelectAddStopPlacementOption}
              onStartMapPick={onStartMapPick}
              onOpenManualPanel={onOpenManualPanel}
              onRetry={onRetryAddStop}
              onDismiss={onDismissAddStopState}
            />
          ) : null}

          {friendlyError ? (
            <div
              role="alert"
              className="space-y-2 rounded-xl border border-danger-border bg-danger-soft p-3 text-body text-danger"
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
                Đang hiển thị lộ trình ước tính (đường chim bay)
              </p>
              <p className="mt-1 text-warning">
                Hệ thống chỉ đường tạm thời gián đoạn. Thứ tự điểm dừng, khoảng cách và thời gian
                dưới đây chỉ là ước tính theo đường thẳng, chưa phải lộ trình theo mặt đường thực tế.
              </p>
            </div>
          ) : null}

          {showLoadingView ? (
            <div className="space-y-2.5" aria-live="polite">
              <div className="flex items-center justify-between text-body text-muted">
                <span className="font-medium text-brand">
                  {loadingStage === 'parsing'
                    ? 'Đang phân tích điểm dừng...'
                    : 'Đang tối ưu thứ tự điểm dừng và tính tuyến đường...'}
                </span>
              </div>
              <div className="space-y-2">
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
                  <div className="text-body text-muted">Quãng đường</div>
                  <div className="mt-0.5 text-body font-bold text-ink">
                    {formatDistanceMeters(tripResponse.total_distance_meters)}
                  </div>
                </div>
                <div className="rounded-xl border border-line bg-surface-muted p-2.5">
                  <div className="text-body text-muted">Thời gian</div>
                  <div className="mt-0.5 text-body font-bold text-ink">
                    {formatDurationSeconds(tripResponse.total_duration_seconds)}
                  </div>
                </div>
                <div className="rounded-xl border border-line bg-surface-muted p-2.5">
                  <div className="text-body text-muted">Điểm dừng</div>
                  <div className="mt-0.5 text-body font-bold text-ink">
                    {tripResponse.stops.length} điểm
                  </div>
                </div>
              </div>

              <ol className="space-y-2" aria-label="Thứ tự các điểm dừng">
                {tripResponse.stops.map((stop) => {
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
                  Tìm kiếm để thêm điểm, kéo thả để đổi thứ tự (2 - 15 điểm)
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

              {draftStops.length > 0 ? (
                <div className="space-y-2">
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleDraftDragEnd}
                  >
                    <SortableContext items={draftStopIds} strategy={verticalListSortingStrategy}>
                      <ul className="space-y-1.5" aria-label="Danh sách điểm dừng thủ công">
                        {draftStops.map((stop, index) => (
                          <SortableDraftStopItem
                            key={draftStopIds[index]}
                            id={draftStopIds[index]}
                            stop={stop}
                            index={index}
                            canDrag={draftStops.length > 1}
                            onFocusStop={onFocusStop}
                            onSetDraftStopRole={onSetDraftStopRole}
                            onRemoveDraftStop={onRemoveDraftStop}
                          />
                        ))}
                      </ul>
                    </SortableContext>
                  </DndContext>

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
        </div>
      ) : null}
    </aside>
  );
}
