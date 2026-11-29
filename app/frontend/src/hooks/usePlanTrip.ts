import { arrayMove } from '@dnd-kit/sortable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createExplicitStopFromSelectedPlace } from '../lib/mapPlace';
import {
  ApiClientError,
  addStopToRoute,
  fetchBackendHealth,
  planTripFromPrompt,
  planTripFromStops,
} from '../services/api';
import type {
  ActiveRouteStopInput,
  AddStopToRouteRequest,
  CoordinateInput,
  ExplicitStopInput,
  HealthStatus,
  MapPickTarget,
  PlaceCandidate,
  PlacementClarificationInfo,
  ResolvedStopDraft,
  SelectedPlace,
  StopMarkerItem,
  TripPlanResponse,
  UnresolvedStopInfo,
} from '../types/trip';

export const MAX_TRIP_STOPS = 15;

export type TripUiStatus = 'idle' | 'loading' | 'planned' | 'needs_disambiguation' | 'error';

export type LoadingStage = 'none' | 'silent' | 'parsing' | 'optimizing';

export type TripErrorState = {
  code: string | null;
  message: string;
};

export type AddStopPendingState =
  | { kind: 'idle' }
  | {
      kind: 'loading';
      label: string;
      routeVersion: number;
    }
  | {
      kind: 'needs_disambiguation';
      routeVersion: number;
      originalPrompt: string;
      unresolvedStop: UnresolvedStopInfo;
      insertedIndex: number | null;
      placementClarification: PlacementClarificationInfo | null;
    }
  | {
      kind: 'needs_placement_clarification';
      routeVersion: number;
      originalPrompt: string;
      placementClarification: PlacementClarificationInfo;
      resolvedNewStop: ResolvedStopDraft | null;
      unresolvedStop: UnresolvedStopInfo | null;
    }
  | {
      kind: 'error';
      routeVersion: number;
      code: string | null;
      message: string;
      canRetry: boolean;
    };

type LastSubmission =
  | { kind: 'prompt'; prompt: string; currentLocation?: CoordinateInput }
  | { kind: 'stops'; stops: ExplicitStopInput[]; pinEnd: boolean; returnToStart: boolean };

type AddStopSubmission =
  | {
      kind: 'prompt';
      prompt: string;
      currentLocation?: CoordinateInput;
      insertIndex?: number;
      loadingLabel: string;
    }
  | {
      kind: 'explicit';
      newStop: ExplicitStopInput;
      insertIndex?: number;
      loadingLabel: string;
    };

export type UsePlanTripOptions = {
  onRoutePlanned?: (trip: TripPlanResponse, prompt: string | null) => void;
};

export type UsePlanTripResult = {
  promptText: string;
  setPromptText: (value: string) => void;
  uiStatus: TripUiStatus;
  loadingStage: LoadingStage;
  tripResponse: TripPlanResponse | null;
  draftStops: ExplicitStopInput[];
  resolvedStopSelections: Record<string, ExplicitStopInput>;
  errorState: TripErrorState | null;
  addStopState: AddStopPendingState;
  isAddingStop: boolean;
  healthStatus: HealthStatus | null;
  mapPickTarget: MapPickTarget | null;
  focusedStopId: string | null;
  isManualPanelOpen: boolean;
  setIsManualPanelOpen: (open: boolean) => void;
  setFocusedStopId: (stopId: string | null) => void;
  setMapPickTarget: (target: MapPickTarget | null) => void;
  mapMarkers: StopMarkerItem[];
  submitPrompt: (overridePrompt?: string, currentLocation?: CoordinateInput | null) => Promise<void>;
  cancelPlanRequest: () => void;
  submitDraftStops: (stopsOverride?: ExplicitStopInput[]) => Promise<void>;
  restorePlannedTrip: (trip: TripPlanResponse, prompt?: string | null) => void;
  addDraftStopFromCandidate: (candidate: PlaceCandidate, asStart?: boolean) => void;
  addDraftStopFromSelectedPlace: (place: SelectedPlace) => boolean;
  addDraftStopFromGps: (coords: CoordinateInput, asStart?: boolean) => void;
  addDraftStopFromMap: (lat: number, lng: number, asStart?: boolean) => void;
  removeDraftStop: (stopId: string) => void;
  setDraftStopRole: (stopId: string, role: 'start' | 'end' | 'middle') => void;
  reorderDraftStops: (fromIndex: number, toIndex: number) => void;
  resolveUnresolvedWithCandidate: (
    unresolved: UnresolvedStopInfo,
    candidate: PlaceCandidate,
  ) => Promise<void>;
  resolveUnresolvedWithCoords: (
    unresolved: UnresolvedStopInfo,
    lat: number,
    lng: number,
    label: string,
    source: string,
  ) => Promise<void>;
  addStopByPrompt: (prompt: string, currentLocation?: CoordinateInput | null) => Promise<boolean>;
  addExplicitStopToRoute: (stop: ExplicitStopInput, insertIndex?: number) => Promise<boolean>;
  resolveAddStopWithCandidate: (candidate: PlaceCandidate) => Promise<boolean>;
  resolveAddStopWithCoords: (
    lat: number,
    lng: number,
    label: string,
    source: string,
    insertIndex?: number | null,
  ) => Promise<boolean>;
  selectAddStopPlacementOption: (insertIndex: number) => Promise<boolean>;
  retryAddStop: () => Promise<boolean>;
  dismissAddStopState: () => void;
  cancelAddStopRequest: () => void;
  retryLastRequest: () => Promise<void>;
  dismissError: () => void;
  clearTrip: () => void;
};

function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof DOMException && cause.name === 'AbortError') ||
    (cause instanceof Error && cause.name === 'AbortError')
  );
}

function toActiveRouteStops(response: TripPlanResponse): ActiveRouteStopInput[] {
  return response.stops.map((stop) => ({
    id: stop.id,
    label: stop.label,
    lat: stop.lat,
    lng: stop.lng,
    is_start: stop.is_start,
    is_end: stop.is_end,
    confidence: stop.confidence,
    source: stop.source,
    address: stop.address,
  }));
}

function createClientStopId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function toExplicitFromPlanned(response: TripPlanResponse): ExplicitStopInput[] {
  return response.stops.map((stop) => ({
    id: stop.id,
    label: stop.label,
    lat: stop.lat,
    lng: stop.lng,
    is_start: stop.is_start,
    is_end: stop.is_end,
    source: stop.source ?? undefined,
    address: stop.address ?? undefined,
    confidence: stop.confidence ?? undefined,
  }));
}

export function usePlanTrip(options: UsePlanTripOptions = {}): UsePlanTripResult {
  const [promptText, setPromptText] = useState('');
  const [uiStatus, setUiStatus] = useState<TripUiStatus>('idle');
  const [loadingStage, setLoadingStage] = useState<LoadingStage>('none');
  const [tripResponse, setTripResponse] = useState<TripPlanResponse | null>(null);
  const [draftStops, setDraftStops] = useState<ExplicitStopInput[]>([]);
  const [resolvedStopSelections, setResolvedStopSelections] = useState<
    Record<string, ExplicitStopInput>
  >({});
  const [errorState, setErrorState] = useState<TripErrorState | null>(null);
  const [addStopState, setAddStopState] = useState<AddStopPendingState>({ kind: 'idle' });
  const [healthStatus, setHealthStatus] = useState<HealthStatus | null>(null);
  const [mapPickTarget, setMapPickTarget] = useState<MapPickTarget | null>(null);
  const [focusedStopId, setFocusedStopId] = useState<string | null>(null);
  const [isManualPanelOpen, setIsManualPanelOpen] = useState(false);

  const onRoutePlannedRef = useRef(options.onRoutePlanned);
  onRoutePlannedRef.current = options.onRoutePlanned;

  const abortControllerRef = useRef<AbortController | null>(null);
  const addStopAbortControllerRef = useRef<AbortController | null>(null);
  const isAddingStopRef = useRef(false);
  const activeRouteVersionRef = useRef(0);
  const tripResponseRef = useRef<TripPlanResponse | null>(tripResponse);
  tripResponseRef.current = tripResponse;
  const draftStopsRef = useRef<ExplicitStopInput[]>(draftStops);
  draftStopsRef.current = draftStops;
  const addStopStateRef = useRef<AddStopPendingState>(addStopState);
  addStopStateRef.current = addStopState;
  const lastSubmissionRef = useRef<LastSubmission | null>(null);
  const lastAddStopSubmissionRef = useRef<AddStopSubmission | null>(null);
  const stageTimersRef = useRef<number[]>([]);

  const clearStageTimers = useCallback((): void => {
    for (const timerId of stageTimersRef.current) {
      window.clearTimeout(timerId);
    }
    stageTimersRef.current = [];
  }, []);

  const startLoadingStages = useCallback((): void => {
    clearStageTimers();
    setLoadingStage('silent');
    const shortTimer = window.setTimeout(() => {
      setLoadingStage('parsing');
    }, 150);
    const longTimer = window.setTimeout(() => {
      setLoadingStage('optimizing');
    }, 1000);
    stageTimersRef.current = [shortTimer, longTimer];
  }, [clearStageTimers]);

  const cancelPlanRequest = useCallback((): void => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    clearStageTimers();
    setLoadingStage('none');
    setUiStatus((status) => status === 'loading' ? tripResponse?.status ?? 'idle' : status);
  }, [clearStageTimers, tripResponse]);

  const cancelAddStopRequest = useCallback((): void => {
    addStopAbortControllerRef.current?.abort();
    addStopAbortControllerRef.current = null;
    isAddingStopRef.current = false;
    setAddStopState((current) => (current.kind === 'loading' ? { kind: 'idle' } : current));
  }, []);

  const dismissAddStopState = useCallback((): void => {
    addStopAbortControllerRef.current?.abort();
    addStopAbortControllerRef.current = null;
    isAddingStopRef.current = false;
    setAddStopState({ kind: 'idle' });
  }, []);

  const invalidateActiveRouteAddStop = useCallback((): void => {
    activeRouteVersionRef.current += 1;
    addStopAbortControllerRef.current?.abort();
    addStopAbortControllerRef.current = null;
    isAddingStopRef.current = false;
    lastAddStopSubmissionRef.current = null;
    setAddStopState({ kind: 'idle' });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchBackendHealth(controller.signal)
      .then((status) => {
        setHealthStatus(status);
      })
      .catch(() => {
        // Health probe is passive; trip planning handles errors explicitly.
      });
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      clearStageTimers();
      abortControllerRef.current?.abort();
      addStopAbortControllerRef.current?.abort();
    };
  }, [clearStageTimers]);

  const executePlanRequest = useCallback(
    async (submission: LastSubmission): Promise<void> => {
      abortControllerRef.current?.abort();
      invalidateActiveRouteAddStop();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      lastSubmissionRef.current = submission;

      setUiStatus('loading');
      setErrorState(null);
      setMapPickTarget(null);
      startLoadingStages();

      try {
        const response =
          submission.kind === 'prompt'
            ? await planTripFromPrompt(
                {
                  prompt: submission.prompt,
                  ...(submission.currentLocation
                    ? { current_location: submission.currentLocation }
                    : {}),
                },
                controller.signal,
              )
            : await planTripFromStops(
                {
                  stops: submission.stops,
                  pin_end: submission.pinEnd,
                  return_to_start: submission.returnToStart,
                },
                controller.signal,
              );

        if (controller.signal.aborted) {
          return;
        }

        clearStageTimers();
        setLoadingStage('none');
        activeRouteVersionRef.current += 1;
        tripResponseRef.current = response;
        setTripResponse(response);

        if (response.status === 'planned') {
          setUiStatus('planned');
          setIsManualPanelOpen(false);
          setResolvedStopSelections({});
          setDraftStops(toExplicitFromPlanned(response));
          setFocusedStopId(response.stops[0]?.id ?? null);
          onRoutePlannedRef.current?.(
            response,
            submission.kind === 'prompt' ? submission.prompt : null,
          );
        } else {
          setUiStatus('needs_disambiguation');
          setResolvedStopSelections({});
          setFocusedStopId(response.resolved_stops[0]?.id ?? null);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          return;
        }
        clearStageTimers();
        setLoadingStage('none');
        setUiStatus('error');
        if (err instanceof ApiClientError) {
          setErrorState({ code: err.code, message: err.message });
        } else {
          setErrorState({
            code: null,
            message: 'Không thể lập lộ trình lúc này. Vui lòng thử lại.',
          });
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [clearStageTimers, invalidateActiveRouteAddStop, startLoadingStages],
  );

  const submitPrompt = useCallback(
    async (overridePrompt?: string, currentLocation?: CoordinateInput | null): Promise<void> => {
      const targetPrompt = (overridePrompt ?? promptText).trim();
      if (overridePrompt !== undefined) {
        setPromptText(overridePrompt);
      }
      if (!targetPrompt) {
        setUiStatus('error');
        setErrorState({
          code: 'LLM_EMPTY_PROMPT',
          message: 'Vui lòng nhập hành trình hoặc chọn một ví dụ để bắt đầu.',
        });
        return;
      }
      setIsManualPanelOpen(false);
      await executePlanRequest({
        kind: 'prompt',
        prompt: targetPrompt,
        currentLocation: currentLocation ?? undefined,
      });
    },
    [executePlanRequest, promptText],
  );

  const submitDraftStops = useCallback(
    async (stopsOverride?: ExplicitStopInput[]): Promise<void> => {
      const targetStops = stopsOverride ?? draftStops;
      if (targetStops.length < 2 || targetStops.length > 15) {
        setUiStatus('error');
        setErrorState({
          code: 'INVALID_TRIP_STOPS',
          message: 'Cần ít nhất 2 điểm dừng và tối đa 15 điểm dừng để tối ưu lộ trình.',
        });
        return;
      }

      const normalizedStops = targetStops.map((stop, index) => ({
        ...stop,
        id: stop.id ?? createClientStopId('stop'),
        is_start: stop.is_start ?? index === 0,
      }));
      const hasExplicitStart = normalizedStops.some((stop) => stop.is_start);
      const stopsWithStart = hasExplicitStart
        ? normalizedStops
        : normalizedStops.map((stop, index) => ({
            ...stop,
            is_start: index === 0,
          }));
      const hasPinnedEnd = stopsWithStart.some((stop) => Boolean(stop.is_end));

      await executePlanRequest({
        kind: 'stops',
        stops: stopsWithStart,
        pinEnd: hasPinnedEnd,
        returnToStart: false,
      });
    },
    [draftStops, executePlanRequest],
  );

  const appendDraftStop = useCallback((nextStop: ExplicitStopInput, asStart = false): void => {
    setDraftStops((prev) => {
      const clearedStart = asStart
        ? prev.map((item) => ({ ...item, is_start: false }))
        : prev;
      const stopWithRole: ExplicitStopInput = {
        ...nextStop,
        is_start: asStart || clearedStart.length === 0,
      };
      return asStart ? [stopWithRole, ...clearedStart] : [...clearedStart, stopWithRole];
    });
    setFocusedStopId(nextStop.id ?? null);
    setErrorState(null);
  }, []);

  const addDraftStopFromCandidate = useCallback(
    (candidate: PlaceCandidate, asStart = false): void => {
      appendDraftStop(
        {
          id: createClientStopId('poi'),
          label: candidate.name,
          lat: candidate.lat,
          lng: candidate.lng,
          source: candidate.source,
          address: candidate.address ?? undefined,
          confidence: candidate.confidence,
        },
        asStart,
      );
    },
    [appendDraftStop],
  );

  const addDraftStopFromSelectedPlace = useCallback(
    (place: SelectedPlace): boolean => {
      if (draftStopsRef.current.length >= MAX_TRIP_STOPS) {
        return false;
      }
      const baseStop = createExplicitStopFromSelectedPlace(place, {
        isStart: draftStopsRef.current.length === 0,
        isEnd: false,
      });
      const existingIds = new Set(draftStopsRef.current.map((item) => item.id).filter(Boolean));
      const uniqueId =
        baseStop.id && !existingIds.has(baseStop.id)
          ? baseStop.id
          : createClientStopId('place');
      appendDraftStop(
        {
          ...baseStop,
          id: uniqueId,
        },
        false,
      );
      return true;
    },
    [appendDraftStop],
  );

  const addDraftStopFromGps = useCallback(
    (coords: CoordinateInput, asStart = true): void => {
      appendDraftStop(
        {
          id: createClientStopId('gps'),
          label: coords.label ?? 'Vị trí hiện tại (GPS)',
          lat: coords.lat,
          lng: coords.lng,
          source: 'gps',
          confidence: 1,
        },
        asStart,
      );
    },
    [appendDraftStop],
  );

  const addDraftStopFromMap = useCallback(
    (lat: number, lng: number, asStart = false): void => {
      const roundedLabel = `Điểm trên bản đồ (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      appendDraftStop(
        {
          id: createClientStopId('pin'),
          label: roundedLabel,
          lat,
          lng,
          source: 'map_pin',
          confidence: 1,
        },
        asStart,
      );
    },
    [appendDraftStop],
  );

  const removeDraftStop = useCallback((stopId: string): void => {
    setDraftStops((prev) => {
      const filtered = prev.filter((item) => item.id !== stopId);
      if (filtered.length > 0 && !filtered.some((item) => item.is_start)) {
        return filtered.map((item, idx) => ({
          ...item,
          is_start: idx === 0,
        }));
      }
      return filtered;
    });
  }, []);

  const setDraftStopRole = useCallback(
    (stopId: string, role: 'start' | 'end' | 'middle'): void => {
      setDraftStops((prev) => {
        const targetIndex = prev.findIndex((item) => item.id === stopId);
        if (targetIndex === -1) {
          return prev;
        }

        const updated = prev.map((item) => {
          if (item.id === stopId) {
            return {
              ...item,
              is_start: role === 'start',
              is_end: role === 'end',
            };
          }
          if (role === 'start' && item.is_start) {
            return { ...item, is_start: false };
          }
          if (role === 'end' && item.is_end) {
            return { ...item, is_end: false };
          }
          return item;
        });

        if (role === 'start' && targetIndex !== 0) {
          const [moved] = updated.splice(targetIndex, 1);
          updated.unshift(moved);
        } else if (role === 'end' && targetIndex !== updated.length - 1) {
          const [moved] = updated.splice(targetIndex, 1);
          updated.push(moved);
        }

        if (updated.length > 0 && !updated.some((item) => item.is_start)) {
          updated[0] = { ...updated[0], is_start: true, is_end: false };
        }

        return updated;
      });
    },
    [],
  );

  const reorderDraftStops = useCallback((fromIndex: number, toIndex: number): void => {
    setDraftStops((prev) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length
      ) {
        return prev;
      }

      const hadPinnedEnd = prev.some((item) => Boolean(item.is_end));
      const prevStartId = prev.find((item) => Boolean(item.is_start))?.id;
      const prevEndId = prev.find((item) => Boolean(item.is_end))?.id;

      const next = arrayMove(prev, fromIndex, toIndex);

      const lastIndex = next.length - 1;
      const startChanged = next[0]?.id !== prevStartId;
      const endChanged = hadPinnedEnd && next[lastIndex]?.id !== prevEndId;

      return next.map((item, idx) => {
        let isStart = Boolean(item.is_start);
        let isEnd = Boolean(item.is_end);
        if (startChanged) {
          isStart = idx === 0;
          if (isStart) {
            isEnd = false;
          }
        }
        if (endChanged) {
          isEnd = idx === lastIndex && !isStart;
        }
        return {
          ...item,
          is_start: isStart,
          is_end: isEnd,
        };
      });
    });
  }, []);

  const applyResolvedSelection = useCallback(
    async (unresolved: UnresolvedStopInfo, replacement: ExplicitStopInput): Promise<void> => {
      if (!tripResponse) {
        return;
      }

      const nextSelections: Record<string, ExplicitStopInput> = {
        ...resolvedStopSelections,
        [unresolved.stop_id]: replacement,
      };
      setResolvedStopSelections(nextSelections);

      const allResolved = tripResponse.unresolved_stops.every(
        (item) => nextSelections[item.stop_id] !== undefined,
      );
      if (!allResolved) {
        return;
      }

      const combinedStops: ExplicitStopInput[] = [
        ...tripResponse.resolved_stops.map((draft) => ({
          id: draft.id,
          label: draft.label,
          lat: draft.lat,
          lng: draft.lng,
          is_start: draft.is_start,
          is_end: draft.is_end,
          source: draft.source ?? undefined,
          address: draft.address ?? undefined,
          confidence: draft.confidence ?? undefined,
        })),
        ...tripResponse.unresolved_stops.map((item) => nextSelections[item.stop_id]),
      ];

      const hasPinnedEnd = combinedStops.some((stop) => Boolean(stop.is_end));
      await executePlanRequest({
        kind: 'stops',
        stops: combinedStops,
        pinEnd: hasPinnedEnd,
        returnToStart: false,
      });
    },
    [executePlanRequest, resolvedStopSelections, tripResponse],
  );

  const resolveUnresolvedWithCandidate = useCallback(
    async (unresolved: UnresolvedStopInfo, candidate: PlaceCandidate): Promise<void> => {
      await applyResolvedSelection(unresolved, {
        id: unresolved.stop_id,
        label: candidate.name,
        lat: candidate.lat,
        lng: candidate.lng,
        is_start: unresolved.is_start,
        is_end: unresolved.is_end,
        source: candidate.source,
        address: candidate.address ?? undefined,
        confidence: candidate.confidence,
      });
    },
    [applyResolvedSelection],
  );

  const resolveUnresolvedWithCoords = useCallback(
    async (
      unresolved: UnresolvedStopInfo,
      lat: number,
      lng: number,
      label: string,
      source: string,
    ): Promise<void> => {
      await applyResolvedSelection(unresolved, {
        id: unresolved.stop_id,
        label,
        lat,
        lng,
        is_start: unresolved.is_start,
        is_end: unresolved.is_end,
        source,
        confidence: 1,
      });
    },
    [applyResolvedSelection],
  );

  const executeAddStopRequest = useCallback(
    async (submission: AddStopSubmission): Promise<boolean> => {
      const currentTrip = tripResponseRef.current;
      if (!currentTrip || currentTrip.status !== 'planned' || currentTrip.stops.length < 2) {
        return false;
      }

      if (isAddingStopRef.current) {
        return false;
      }

      if (currentTrip.stops.length >= MAX_TRIP_STOPS) {
        setAddStopState({
          kind: 'error',
          routeVersion: activeRouteVersionRef.current,
          code: 'MAX_TRIP_STOPS_EXCEEDED',
          message:
            'Lộ trình đã đạt giới hạn tối đa 15 điểm dừng. Vui lòng bỏ bớt điểm trước khi thêm điểm mới.',
          canRetry: false,
        });
        return false;
      }

      const targetRouteVersion = activeRouteVersionRef.current;
      const controller = new AbortController();
      addStopAbortControllerRef.current = controller;
      isAddingStopRef.current = true;
      lastAddStopSubmissionRef.current = submission;

      setMapPickTarget(null);
      setAddStopState({
        kind: 'loading',
        label: submission.loadingLabel,
        routeVersion: targetRouteVersion,
      });

      const payload: AddStopToRouteRequest =
        submission.kind === 'prompt'
          ? {
              current_stops: toActiveRouteStops(currentTrip),
              prompt: submission.prompt,
              ...(submission.insertIndex !== undefined
                ? { insert_index: submission.insertIndex }
                : {}),
              ...(submission.currentLocation
                ? { current_location: submission.currentLocation }
                : {}),
            }
          : {
              current_stops: toActiveRouteStops(currentTrip),
              new_stop: submission.newStop,
              ...(submission.insertIndex !== undefined
                ? { insert_index: submission.insertIndex }
                : {}),
            };

      try {
        const response = await addStopToRoute(payload, controller.signal);
        if (controller.signal.aborted || activeRouteVersionRef.current !== targetRouteVersion) {
          return false;
        }

        if (response.status === 'planned') {
          const updatedTrip: TripPlanResponse = {
            status: 'planned',
            trip_id: null,
            stops: response.stops,
            resolved_stops: [],
            unresolved_stops: [],
            total_distance_meters: response.total_distance_meters,
            total_duration_seconds: response.total_duration_seconds,
            geometry: response.geometry,
            legs: response.legs,
            routing_mode: response.routing_mode,
            warning: response.warning,
            cache_hit: response.cache_hit,
            duration_ms: response.duration_ms,
            stage_timings_ms: response.stage_timings_ms,
            llm_provider: response.llm_provider,
            request_id: response.request_id,
            created_at: null,
          };
          activeRouteVersionRef.current += 1;
          tripResponseRef.current = updatedTrip;
          setTripResponse(updatedTrip);
          setUiStatus('planned');
          setIsManualPanelOpen(false);
          setResolvedStopSelections({});
          setDraftStops(toExplicitFromPlanned(updatedTrip));
          setFocusedStopId(response.added_stop_id ?? updatedTrip.stops[0]?.id ?? null);
          setAddStopState({ kind: 'idle' });
          onRoutePlannedRef.current?.(updatedTrip, null);
          return true;
        }

        if (
          response.status === 'needs_placement_clarification' &&
          response.placement_clarification
        ) {
          setAddStopState({
            kind: 'needs_placement_clarification',
            routeVersion: targetRouteVersion,
            originalPrompt: submission.kind === 'prompt' ? submission.prompt : '',
            placementClarification: response.placement_clarification,
            resolvedNewStop: response.resolved_new_stop,
            unresolvedStop: response.unresolved_stop,
          });
          return false;
        }

        if (response.status === 'needs_disambiguation' && response.unresolved_stop) {
          setAddStopState({
            kind: 'needs_disambiguation',
            routeVersion: targetRouteVersion,
            originalPrompt: submission.kind === 'prompt' ? submission.prompt : '',
            unresolvedStop: response.unresolved_stop,
            insertedIndex: response.inserted_index,
            placementClarification: response.placement_clarification,
          });
          return false;
        }

        setAddStopState({
          kind: 'error',
          routeVersion: targetRouteVersion,
          code: null,
          message:
            response.warning ??
            'Không thể thêm điểm vào lộ trình lúc này. Lộ trình hiện tại vẫn được giữ nguyên.',
          canRetry: true,
        });
        return false;
      } catch (err: unknown) {
        if (
          isAbortError(err) ||
          controller.signal.aborted ||
          activeRouteVersionRef.current !== targetRouteVersion
        ) {
          return false;
        }
        if (err instanceof ApiClientError) {
          setAddStopState({
            kind: 'error',
            routeVersion: targetRouteVersion,
            code: err.code,
            message: err.message,
            canRetry: err.code !== 'MAX_TRIP_STOPS_EXCEEDED',
          });
        } else {
          setAddStopState({
            kind: 'error',
            routeVersion: targetRouteVersion,
            code: null,
            message:
              'Không thể thêm điểm vào lộ trình lúc này. Lộ trình hiện tại vẫn được giữ nguyên.',
            canRetry: true,
          });
        }
        return false;
      } finally {
        if (addStopAbortControllerRef.current === controller) {
          addStopAbortControllerRef.current = null;
          isAddingStopRef.current = false;
        }
      }
    },
    [],
  );

  const addStopByPrompt = useCallback(
    async (prompt: string, currentLocation?: CoordinateInput | null): Promise<boolean> => {
      const cleanedPrompt = prompt.trim();
      if (!cleanedPrompt) {
        return false;
      }
      setIsManualPanelOpen(false);
      return await executeAddStopRequest({
        kind: 'prompt',
        prompt: cleanedPrompt,
        currentLocation: currentLocation ?? undefined,
        loadingLabel: 'Đang phân tích điểm ghé và cập nhật lộ trình...',
      });
    },
    [executeAddStopRequest],
  );

  const addExplicitStopToRoute = useCallback(
    async (stop: ExplicitStopInput, insertIndex?: number): Promise<boolean> => {
      return await executeAddStopRequest({
        kind: 'explicit',
        newStop: {
          ...stop,
          is_start: false,
          is_end: false,
        },
        insertIndex,
        loadingLabel: `Đang thêm "${stop.label ?? 'điểm mới'}" vào lộ trình...`,
      });
    },
    [executeAddStopRequest],
  );

  const resolveAddStopWithCandidate = useCallback(
    async (candidate: PlaceCandidate): Promise<boolean> => {
      const current = addStopStateRef.current;
      const insertIndex =
        current.kind === 'needs_disambiguation' && current.insertedIndex !== null
          ? current.insertedIndex
          : undefined;
      return await executeAddStopRequest({
        kind: 'explicit',
        newStop: {
          id: candidate.id !== null ? `place-${candidate.id}` : createClientStopId('poi'),
          label: candidate.name,
          lat: candidate.lat,
          lng: candidate.lng,
          is_start: false,
          is_end: false,
          source: candidate.source,
          address: candidate.address ?? undefined,
          confidence: candidate.confidence,
        },
        insertIndex,
        loadingLabel: `Đang thêm "${candidate.name}" vào lộ trình...`,
      });
    },
    [executeAddStopRequest],
  );

  const resolveAddStopWithCoords = useCallback(
    async (
      lat: number,
      lng: number,
      label: string,
      source: string,
      insertIndexOverride?: number | null,
    ): Promise<boolean> => {
      const current = addStopStateRef.current;
      const resolvedIndex =
        insertIndexOverride !== undefined
          ? insertIndexOverride
          : current.kind === 'needs_disambiguation'
            ? current.insertedIndex
            : null;
      return await executeAddStopRequest({
        kind: 'explicit',
        newStop: {
          id: createClientStopId('pin'),
          label,
          lat,
          lng,
          is_start: false,
          is_end: false,
          source,
          confidence: 1,
        },
        insertIndex: resolvedIndex ?? undefined,
        loadingLabel: `Đang thêm "${label}" vào lộ trình...`,
      });
    },
    [executeAddStopRequest],
  );

  const selectAddStopPlacementOption = useCallback(
    async (insertIndex: number): Promise<boolean> => {
      const current = addStopStateRef.current;
      if (
        current.kind !== 'needs_placement_clarification' ||
        current.routeVersion !== activeRouteVersionRef.current
      ) {
        return false;
      }

      if (current.resolvedNewStop) {
        const resolved = current.resolvedNewStop;
        return await executeAddStopRequest({
          kind: 'explicit',
          newStop: {
            id: resolved.id,
            label: resolved.label,
            lat: resolved.lat,
            lng: resolved.lng,
            is_start: false,
            is_end: false,
            source: resolved.source ?? undefined,
            address: resolved.address ?? undefined,
            confidence: resolved.confidence ?? undefined,
          },
          insertIndex,
          loadingLabel: `Đang chèn "${resolved.label}" vào lộ trình...`,
        });
      }

      if (current.unresolvedStop) {
        setAddStopState({
          kind: 'needs_disambiguation',
          routeVersion: current.routeVersion,
          originalPrompt: current.originalPrompt,
          unresolvedStop: current.unresolvedStop,
          insertedIndex: insertIndex,
          placementClarification: null,
        });
        return false;
      }

      if (current.originalPrompt) {
        return await executeAddStopRequest({
          kind: 'prompt',
          prompt: current.originalPrompt,
          insertIndex,
          loadingLabel: 'Đang chèn điểm ghé vào vị trí đã chọn...',
        });
      }
      return false;
    },
    [executeAddStopRequest],
  );

  const retryAddStop = useCallback(async (): Promise<boolean> => {
    const last = lastAddStopSubmissionRef.current;
    if (!last) {
      return false;
    }
    return await executeAddStopRequest(last);
  }, [executeAddStopRequest]);

  const retryLastRequest = useCallback(async (): Promise<void> => {
    if (lastSubmissionRef.current) {
      await executePlanRequest(lastSubmissionRef.current);
      return;
    }
    await submitPrompt();
  }, [executePlanRequest, submitPrompt]);

  const dismissError = useCallback((): void => {
    setErrorState(null);
    setUiStatus((status) => (status === 'error' ? tripResponse?.status ?? 'idle' : status));
  }, [tripResponse]);

  const restorePlannedTrip = useCallback(
    (trip: TripPlanResponse, prompt?: string | null): void => {
      if (trip.status !== 'planned' || trip.stops.length < 2) {
        return;
      }
      abortControllerRef.current?.abort();
      invalidateActiveRouteAddStop();
      clearStageTimers();
      setLoadingStage('none');
      activeRouteVersionRef.current += 1;
      const explicitStops = toExplicitFromPlanned(trip);
      lastSubmissionRef.current = {
        kind: 'stops',
        stops: explicitStops,
        pinEnd: explicitStops.some((stop) => Boolean(stop.is_end)),
        returnToStart: false,
      };
      tripResponseRef.current = trip;
      setTripResponse(trip);
      setUiStatus('planned');
      setIsManualPanelOpen(false);
      setResolvedStopSelections({});
      setDraftStops(explicitStops);
      setErrorState(null);
      setMapPickTarget(null);
      setFocusedStopId(trip.stops[0]?.id ?? null);
      if (prompt !== undefined) {
        setPromptText(prompt ?? '');
      }
    },
    [clearStageTimers, invalidateActiveRouteAddStop],
  );

  const clearTrip = useCallback((): void => {
    abortControllerRef.current?.abort();
    invalidateActiveRouteAddStop();
    clearStageTimers();
    setLoadingStage('none');
    tripResponseRef.current = null;
    setTripResponse(null);
    setDraftStops([]);
    setResolvedStopSelections({});
    setErrorState(null);
    setMapPickTarget(null);
    setFocusedStopId(null);
    setUiStatus('idle');
  }, [clearStageTimers, invalidateActiveRouteAddStop]);

  const mapMarkers = useMemo<StopMarkerItem[]>(() => {
    if (tripResponse?.status === 'planned' && tripResponse.stops.length > 0 && !isManualPanelOpen) {
      return tripResponse.stops.map((stop) => ({
        id: stop.id,
        label: stop.label,
        lat: stop.lat,
        lng: stop.lng,
        orderIndex: stop.order_index,
        isStart: stop.is_start,
        isEnd: stop.is_end,
        address: stop.address,
        source: stop.source,
        confidence: stop.confidence,
      }));
    }

    if (tripResponse?.status === 'needs_disambiguation') {
      const items: StopMarkerItem[] = tripResponse.resolved_stops.map((draft, index) => ({
        id: draft.id,
        label: draft.label,
        lat: draft.lat,
        lng: draft.lng,
        orderIndex: index + 1,
        isStart: draft.is_start,
        isEnd: draft.is_end,
        isResolvedDraft: true,
        address: draft.address,
        source: draft.source,
        confidence: draft.confidence,
      }));

      for (const selected of Object.values(resolvedStopSelections)) {
        if (
          typeof selected.lat === 'number' &&
          typeof selected.lng === 'number' &&
          selected.id &&
          selected.label
        ) {
          items.push({
            id: selected.id,
            label: selected.label,
            lat: selected.lat,
            lng: selected.lng,
            orderIndex: items.length + 1,
            isStart: Boolean(selected.is_start),
            isEnd: Boolean(selected.is_end),
            isResolvedDraft: true,
            address: selected.address ?? null,
            source: selected.source ?? null,
            confidence: selected.confidence ?? null,
          });
        }
      }
      return items;
    }

    return draftStops
      .filter(
        (stop): stop is ExplicitStopInput & { lat: number; lng: number } =>
          typeof stop.lat === 'number' && typeof stop.lng === 'number',
      )
      .map((stop, index) => ({
        id: stop.id ?? `draft-${index}`,
        label: stop.label ?? `Điểm ${index + 1}`,
        lat: stop.lat,
        lng: stop.lng,
        orderIndex: index + 1,
        isStart: Boolean(stop.is_start),
        isEnd: Boolean(stop.is_end),
        isResolvedDraft: true,
        address: stop.address ?? null,
        source: stop.source ?? null,
        confidence: stop.confidence ?? null,
      }));
  }, [draftStops, isManualPanelOpen, resolvedStopSelections, tripResponse]);

  return {
    promptText,
    setPromptText,
    uiStatus,
    loadingStage,
    tripResponse,
    draftStops,
    resolvedStopSelections,
    errorState,
    addStopState,
    isAddingStop: addStopState.kind === 'loading',
    healthStatus,
    mapPickTarget,
    focusedStopId,
    isManualPanelOpen,
    setIsManualPanelOpen,
    setFocusedStopId,
    setMapPickTarget,
    mapMarkers,
    submitPrompt,
    cancelPlanRequest,
    submitDraftStops,
    restorePlannedTrip,
    addDraftStopFromCandidate,
    addDraftStopFromSelectedPlace,
    addDraftStopFromGps,
    addDraftStopFromMap,
    removeDraftStop,
    setDraftStopRole,
    reorderDraftStops,
    resolveUnresolvedWithCandidate,
    resolveUnresolvedWithCoords,
    addStopByPrompt,
    addExplicitStopToRoute,
    resolveAddStopWithCandidate,
    resolveAddStopWithCoords,
    selectAddStopPlacementOption,
    retryAddStop,
    dismissAddStopState,
    cancelAddStopRequest,
    retryLastRequest,
    dismissError,
    clearTrip,
  };
}
