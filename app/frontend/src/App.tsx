import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { MapCanvas } from './components/MapCanvas';
import { PlaceCard } from './components/PlaceCard';
import { PromptBar } from './components/PromptBar';
import { TripSheet } from './components/TripSheet';
import { useGeolocation } from './hooks/useGeolocation';
import { MAX_TRIP_STOPS, usePlanTrip } from './hooks/usePlanTrip';
import { useSpeechPrompt } from './hooks/useSpeechPrompt';
import { useUnifiedSearch } from './hooks/useUnifiedSearch';
import type { PlaceSelectionOptions } from './hooks/useUnifiedSearch';
import { useVisualViewportOffset } from './hooks/useVisualViewportOffset';
import { cn } from './lib/cn';
import {
  buildDirectionsStops,
  createExplicitStopFromSelectedPlace,
  createSelectedPlaceFromStopMarker,
  hasValidCoordinates,
} from './lib/mapPlace';
import type {
  CoordinateInput,
  MapPickTarget,
  PlaceCandidate,
  SelectedPlace,
  TripPlanResponse,
  UnresolvedStopInfo,
} from './types/trip';

const ADMIN_LOGS_PATH = '/admin/logs';

const DayPlannerPage = lazy(() =>
  import('./components/DayPlannerPage').then((module) => ({ default: module.DayPlannerPage })),
);
const PublicSharedPage = lazy(() =>
  import('./components/PublicSharedPage').then((module) => ({ default: module.PublicSharedPage })),
);
const AdminLogsPage = lazy(() =>
  import('./components/AdminLogsPage').then((module) => ({
    default: module.AdminLogsPage,
  })),
);

function isAdminLogsRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === ADMIN_LOGS_PATH;
}

type DirectionsFromHereState =
  | { status: 'idle'; placeId: null; errorMessage: null }
  | { status: 'locating'; placeId: string; errorMessage: null }
  | { status: 'error'; placeId: string; errorMessage: string };

const IDLE_DIRECTIONS_STATE: DirectionsFromHereState = {
  status: 'idle',
  placeId: null,
  errorMessage: null,
};

function StopraMapShell(): JSX.Element {
  const gps = useGeolocation();
  const [gpsRecenterRequest, setGpsRecenterRequest] = useState<CoordinateInput & { nonce: number }>();
  const [selectedPlace, setSelectedPlace] = useState<SelectedPlace | null>(null);
  const [emphasizedDirectionsPlaceId, setEmphasizedDirectionsPlaceId] = useState<string | null>(
    null,
  );
  const [directionsState, setDirectionsState] =
    useState<DirectionsFromHereState>(IDLE_DIRECTIONS_STATE);
  const [placeCardAddNotice, setPlaceCardAddNotice] = useState<string | null>(null);
  const [isTripDetailOpen, setIsTripDetailOpen] = useState(false);
  const [isMapInspectHintVisible, setIsMapInspectHintVisible] = useState(false);
  const keyboardOffsetPx = useVisualViewportOffset();

  const {
    position: gpsPosition,
    requestLocation,
    clearLocation,
    requestCurrentPosition,
    cancelCurrentPosition,
  } = gps;
  const latestGpsPosition = useRef(gpsPosition);
  useEffect(() => {
    latestGpsPosition.current = gpsPosition;
  }, [gpsPosition]);

  const selectedPlaceRef = useRef<SelectedPlace | null>(selectedPlace);
  selectedPlaceRef.current = selectedPlace;

  const directionsRequestIdRef = useRef(0);

  const resetDirectionsFlow = useCallback(
    (clearEmphasis = false): void => {
      directionsRequestIdRef.current += 1;
      cancelCurrentPosition();
      setDirectionsState(IDLE_DIRECTIONS_STATE);
      if (clearEmphasis) {
        setEmphasizedDirectionsPlaceId(null);
      }
    },
    [cancelCurrentPosition],
  );

  const {
    isSupported: isSpeechSupported,
    status: speechStatus,
    error: speechError,
    useBrowserFallback,
    startListening,
    stopListening,
    cancelListening,
  } = useSpeechPrompt();

  const {
    promptText,
    setPromptText,
    uiStatus,
    loadingStage,
    tripResponse,
    draftStops,
    resolvedStopSelections,
    errorState,
    addStopState,
    isAddingStop,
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
    addDraftStopFromCandidate,
    addDraftStopFromSelectedPlace,
    addDraftStopFromGps,
    addDraftStopFromMap,
    removeDraftStop,
    setDraftStopRole,
    resolveUnresolvedWithCandidate,
    resolveUnresolvedWithCoords,
    addStopByPrompt,
    addExplicitStopToRoute,
    resolveAddStopWithCandidate,
    resolveAddStopWithCoords,
    selectAddStopPlacementOption,
    retryAddStop,
    dismissAddStopState,
    retryLastRequest,
    dismissError,
    clearTrip,
  } = usePlanTrip();

  const handleSelectUnifiedPlace = useCallback(
    (place: SelectedPlace, options?: PlaceSelectionOptions): void => {
      resetDirectionsFlow();
      setPlaceCardAddNotice(null);
      setMapPickTarget(null);
      setFocusedStopId(null);
      setIsTripDetailOpen(false);
      setIsManualPanelOpen(false);
      setIsMapInspectHintVisible(false);
      dismissError();
      setEmphasizedDirectionsPlaceId(options?.emphasizeDirectionsFromHere ? place.id : null);
      setSelectedPlace(place);
    },
    [dismissError, resetDirectionsFlow, setFocusedStopId, setIsManualPanelOpen, setMapPickTarget],
  );

  const handlePlanRouteFromUnifiedSearch = useCallback(
    async (prompt: string): Promise<void> => {
      resetDirectionsFlow(true);
      setPlaceCardAddNotice(null);
      setMapPickTarget(null);
      setSelectedPlace(null);
      setIsMapInspectHintVisible(false);
      await submitPrompt(prompt, latestGpsPosition.current);
    },
    [resetDirectionsFlow, setMapPickTarget, submitPrompt],
  );

  const handleAddStopFromUnifiedSearch = useCallback(
    async (prompt: string): Promise<void> => {
      resetDirectionsFlow(true);
      setPlaceCardAddNotice(null);
      setMapPickTarget(null);
      setSelectedPlace(null);
      setIsMapInspectHintVisible(false);
      await addStopByPrompt(prompt, latestGpsPosition.current);
    },
    [addStopByPrompt, resetDirectionsFlow, setMapPickTarget],
  );

  const unifiedSearch = useUnifiedSearch({
    hasActiveRoute: tripResponse?.status === 'planned',
    onSelectPlace: handleSelectUnifiedPlace,
    onPlanRoute: handlePlanRouteFromUnifiedSearch,
    onAddStopToRoute: handleAddStopFromUnifiedSearch,
  });

  const {
    panel: searchPanel,
    isSearching: isPlaceSearching,
    handleInputChange: handleUnifiedInputChange,
    submitQuery: submitUnifiedQuery,
    selectCandidate: selectUnifiedCandidate,
    choosePlaceSearchFromAmbiguous,
    chooseRoutePlanFromAmbiguous,
    choosePlaceSearchFromNoRoute,
    retrySearch: retryUnifiedSearch,
    dismissPanel: dismissUnifiedSearchPanel,
    cancelSearch: cancelUnifiedSearch,
  } = unifiedSearch;

  const previousTripResponseRef = useRef<TripPlanResponse | null>(null);
  useEffect(() => {
    if (tripResponse && tripResponse !== previousTripResponseRef.current) {
      previousTripResponseRef.current = tripResponse;
      if (tripResponse.status === 'planned') {
        setIsTripDetailOpen(false);
      }
    } else if (!tripResponse) {
      previousTripResponseRef.current = null;
    }
  }, [tripResponse]);

  const handleToggleGps = useCallback((): void => {
    if (gpsPosition) {
      clearLocation();
      return;
    }
    void requestLocation();
  }, [clearLocation, gpsPosition, requestLocation]);

  const handleRecenterGps = useCallback((): void => {
    const fix = gps.trackedPosition ?? gpsPosition;
    if (fix) {
      setGpsRecenterRequest({ lat: fix.lat, lng: fix.lng, nonce: Date.now() });
    }
  }, [gps.trackedPosition, gpsPosition]);

  const handleUnifiedSubmit = useCallback(
    (rawText: string, source: 'text' | 'voice'): void => {
      if (source === 'text') {
        cancelListening();
      }
      cancelPlanRequest();
      resetDirectionsFlow(true);
      setMapPickTarget(null);
      setPromptText(rawText);
      setIsMapInspectHintVisible(false);
      void submitUnifiedQuery(rawText);
    },
    [
      cancelListening,
      cancelPlanRequest,
      resetDirectionsFlow,
      setMapPickTarget,
      setPromptText,
      submitUnifiedQuery,
    ],
  );

  const handleToggleSpeech = useCallback((): void => {
    if (speechStatus === 'recording') {
      stopListening();
      return;
    }
    if (speechStatus === 'requesting') {
      cancelListening();
      return;
    }
    cancelPlanRequest();
    cancelUnifiedSearch();
    resetDirectionsFlow();
    startListening((transcript) => {
      handleUnifiedSubmit(transcript, 'voice');
    });
  }, [
    cancelListening,
    cancelPlanRequest,
    cancelUnifiedSearch,
    handleUnifiedSubmit,
    resetDirectionsFlow,
    speechStatus,
    startListening,
    stopListening,
  ]);

  const handlePromptChange = useCallback(
    (value: string): void => {
      setPromptText(value);
      setIsMapInspectHintVisible(false);
      handleUnifiedInputChange(value);
    },
    [handleUnifiedInputChange, setPromptText],
  );

  const handleSubmitPrompt = useCallback(
    (overridePrompt?: string): void => {
      const targetText = overridePrompt ?? promptText;
      handleUnifiedSubmit(targetText, 'text');
    },
    [handleUnifiedSubmit, promptText],
  );

  const handlePickPlaceOnMap = useCallback((): void => {
    dismissUnifiedSearchPanel();
    resetDirectionsFlow(true);
    setMapPickTarget(null);
    setSelectedPlace(null);
    setIsTripDetailOpen(false);
    setIsManualPanelOpen(false);
    setIsMapInspectHintVisible(true);
  }, [dismissUnifiedSearchPanel, resetDirectionsFlow, setIsManualPanelOpen, setMapPickTarget]);

  const handleToggleManualPanel = useCallback((): void => {
    const nextOpen = !isManualPanelOpen;
    setIsManualPanelOpen(nextOpen);
    if (nextOpen) {
      dismissUnifiedSearchPanel();
      resetDirectionsFlow(true);
      setMapPickTarget(null);
      setIsMapInspectHintVisible(false);
      setSelectedPlace(null);
      setIsTripDetailOpen(false);
    }
  }, [
    dismissUnifiedSearchPanel,
    isManualPanelOpen,
    resetDirectionsFlow,
    setIsManualPanelOpen,
    setMapPickTarget,
  ]);

  const handleOpenManualPanel = useCallback((): void => {
    dismissUnifiedSearchPanel();
    resetDirectionsFlow(true);
    setMapPickTarget(null);
    setIsMapInspectHintVisible(false);
    setSelectedPlace(null);
    setIsTripDetailOpen(false);
    setIsManualPanelOpen(true);
  }, [dismissUnifiedSearchPanel, resetDirectionsFlow, setIsManualPanelOpen, setMapPickTarget]);

  const handleStartMapPick = useCallback(
    (target: MapPickTarget): void => {
      resetDirectionsFlow(true);
      setSelectedPlace(null);
      setMapPickTarget(target);
    },
    [resetDirectionsFlow, setMapPickTarget],
  );

  const handleAddGpsStartStop = useCallback((): void => {
    if (gpsPosition) {
      addDraftStopFromGps(gpsPosition, true);
      setIsManualPanelOpen(true);
      return;
    }
    void requestLocation().then((coords) => {
      if (coords) {
        addDraftStopFromGps(coords, true);
        setIsManualPanelOpen(true);
      }
    });
  }, [addDraftStopFromGps, gpsPosition, requestLocation, setIsManualPanelOpen]);

  const handleAddCandidateStop = useCallback(
    (candidate: PlaceCandidate): void => {
      addDraftStopFromCandidate(candidate, false);
    },
    [addDraftStopFromCandidate],
  );

  const handleAddSelectedPlaceToRoute = useCallback(async (): Promise<void> => {
    const targetPlace = selectedPlaceRef.current;
    if (!targetPlace || !hasValidCoordinates(targetPlace.lat, targetPlace.lng)) {
      return;
    }

    if (tripResponse?.status === 'planned') {
      if (isAddingStop) {
        return;
      }
      if (tripResponse.stops.length >= MAX_TRIP_STOPS) {
        setPlaceCardAddNotice(
          'Lộ trình đã đạt giới hạn tối đa 15 điểm dừng. Hãy bỏ bớt điểm trước khi thêm điểm mới.',
        );
        return;
      }

      const explicitStop = createExplicitStopFromSelectedPlace(targetPlace, {
        isStart: false,
        isEnd: false,
      });
      setPlaceCardAddNotice(null);
      resetDirectionsFlow(true);
      dismissUnifiedSearchPanel();
      cancelListening();
      await addExplicitStopToRoute(explicitStop);
      setSelectedPlace((current) => (current?.id === targetPlace.id ? null : current));
      return;
    }

    const added = addDraftStopFromSelectedPlace(targetPlace);
    if (!added) {
      setPlaceCardAddNotice('Danh sách thủ công đã đạt giới hạn tối đa 15 điểm dừng.');
      return;
    }
    setPlaceCardAddNotice(null);
    resetDirectionsFlow(true);
    dismissUnifiedSearchPanel();
    setSelectedPlace(null);
    setIsTripDetailOpen(false);
    setIsManualPanelOpen(true);
  }, [
    addDraftStopFromSelectedPlace,
    addExplicitStopToRoute,
    cancelListening,
    dismissUnifiedSearchPanel,
    isAddingStop,
    resetDirectionsFlow,
    setIsManualPanelOpen,
    tripResponse,
  ]);

  const handleDirectionsFromCurrentLocation = useCallback(async (): Promise<void> => {
    const targetPlace = selectedPlaceRef.current;
    if (!targetPlace || !hasValidCoordinates(targetPlace.lat, targetPlace.lng)) {
      return;
    }

    const requestId = directionsRequestIdRef.current + 1;
    directionsRequestIdRef.current = requestId;
    setDirectionsState({
      status: 'locating',
      placeId: targetPlace.id,
      errorMessage: null,
    });

    const outcome = await requestCurrentPosition();
    if (
      requestId !== directionsRequestIdRef.current ||
      selectedPlaceRef.current?.id !== targetPlace.id
    ) {
      return;
    }

    if (outcome.status === 'cancelled') {
      setDirectionsState(IDLE_DIRECTIONS_STATE);
      return;
    }

    if (outcome.status === 'error') {
      setDirectionsState({
        status: 'error',
        placeId: targetPlace.id,
        errorMessage: outcome.message,
      });
      return;
    }

    if (!hasValidCoordinates(outcome.position.lat, outcome.position.lng)) {
      setDirectionsState({
        status: 'error',
        placeId: targetPlace.id,
        errorMessage:
          'Thiết bị trả về tọa độ GPS không hợp lệ. Vui lòng thử lại hoặc chọn điểm xuất phát trên bản đồ.',
      });
      return;
    }

    const explicitStops = buildDirectionsStops(outcome.position, targetPlace, 'gps');
    setDirectionsState(IDLE_DIRECTIONS_STATE);
    setEmphasizedDirectionsPlaceId(null);
    setSelectedPlace(null);
    dismissUnifiedSearchPanel();
    cancelListening();
    await submitDraftStops(explicitStops);
  }, [cancelListening, dismissUnifiedSearchPanel, requestCurrentPosition, submitDraftStops]);

  const handleCancelDirectionsGps = useCallback((): void => {
    resetDirectionsFlow();
  }, [resetDirectionsFlow]);

  const handlePickDirectionsOriginOnMap = useCallback((): void => {
    const targetPlace = selectedPlaceRef.current;
    if (!targetPlace || !hasValidCoordinates(targetPlace.lat, targetPlace.lng)) {
      return;
    }
    directionsRequestIdRef.current += 1;
    cancelCurrentPosition();
    setMapPickTarget({
      kind: 'directions_origin',
      destination: targetPlace,
    });
  }, [cancelCurrentPosition, setMapPickTarget]);

  const handleMapPick = useCallback(
    (lat: number, lng: number): void => {
      if (!mapPickTarget) {
        return;
      }
      if (mapPickTarget.kind === 'directions_origin') {
        if (!hasValidCoordinates(lat, lng)) {
          return;
        }
        const destination = mapPickTarget.destination;
        setMapPickTarget(null);
        resetDirectionsFlow(true);
        setSelectedPlace(null);
        dismissUnifiedSearchPanel();
        cancelListening();
        const explicitStops = buildDirectionsStops(
          {
            lat,
            lng,
            label: `Điểm xuất phát (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
          },
          destination,
          'map_pin',
        );
        void submitDraftStops(explicitStops);
        return;
      }
      if (mapPickTarget.kind === 'add_stop_pin') {
        if (!hasValidCoordinates(lat, lng)) {
          return;
        }
        const label = `${mapPickTarget.labelHint} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
        const insertIndex = mapPickTarget.insertIndex;
        setMapPickTarget(null);
        void resolveAddStopWithCoords(lat, lng, label, 'map_pin', insertIndex);
        return;
      }
      if (mapPickTarget.kind === 'unresolved') {
        const targetUnresolved = tripResponse?.unresolved_stops.find(
          (item) => item.stop_id === mapPickTarget.stopId,
        );
        setMapPickTarget(null);
        if (targetUnresolved) {
          void resolveUnresolvedWithCoords(
            targetUnresolved,
            lat,
            lng,
            `${targetUnresolved.original_query} (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
            'map_pin',
          );
        }
        return;
      }

      addDraftStopFromMap(lat, lng, mapPickTarget.kind === 'start');
      setIsManualPanelOpen(true);
      setMapPickTarget(null);
    },
    [
      addDraftStopFromMap,
      cancelListening,
      dismissUnifiedSearchPanel,
      mapPickTarget,
      resetDirectionsFlow,
      resolveAddStopWithCoords,
      resolveUnresolvedWithCoords,
      setIsManualPanelOpen,
      setMapPickTarget,
      submitDraftStops,
      tripResponse,
    ],
  );

  const handleInspectMapPlace = useCallback(
    (place: SelectedPlace): void => {
      if (mapPickTarget) {
        return;
      }
      dismissUnifiedSearchPanel();
      resetDirectionsFlow(true);
      setPlaceCardAddNotice(null);
      setIsMapInspectHintVisible(false);
      setFocusedStopId(null);
      setIsTripDetailOpen(false);
      setSelectedPlace(place);
    },
    [dismissUnifiedSearchPanel, mapPickTarget, resetDirectionsFlow, setFocusedStopId],
  );

  const handleSelectMarker = useCallback(
    (stopId: string): void => {
      if (mapPickTarget) {
        return;
      }
      dismissUnifiedSearchPanel();
      resetDirectionsFlow(true);
      setPlaceCardAddNotice(null);
      setIsMapInspectHintVisible(false);
      setFocusedStopId(stopId);
      const marker = mapMarkers.find((item) => item.id === stopId);
      if (marker) {
        setIsTripDetailOpen(false);
        setSelectedPlace(createSelectedPlaceFromStopMarker(marker));
      }
    },
    [dismissUnifiedSearchPanel, mapMarkers, mapPickTarget, resetDirectionsFlow, setFocusedStopId],
  );

  const handleClosePlaceCard = useCallback((): void => {
    resetDirectionsFlow(true);
    setPlaceCardAddNotice(null);
    if (selectedPlace?.origin === 'route_stop') {
      setFocusedStopId(null);
    }
    setSelectedPlace(null);
  }, [resetDirectionsFlow, selectedPlace, setFocusedStopId]);

  const handleOpenTripDetail = useCallback((): void => {
    resetDirectionsFlow(true);
    setSelectedPlace(null);
    setIsTripDetailOpen(true);
  }, [resetDirectionsFlow]);

  const handleResolveWithCandidate = useCallback(
    (unresolved: UnresolvedStopInfo, candidate: PlaceCandidate): void => {
      void resolveUnresolvedWithCandidate(unresolved, candidate);
    },
    [resolveUnresolvedWithCandidate],
  );

  const handleResolveWithGps = useCallback(
    (unresolved: UnresolvedStopInfo): void => {
      if (gpsPosition) {
        void resolveUnresolvedWithCoords(
          unresolved,
          gpsPosition.lat,
          gpsPosition.lng,
          gpsPosition.label ?? 'Vị trí hiện tại (GPS)',
          'gps',
        );
        return;
      }
      void requestLocation().then((coords) => {
        if (coords) {
          void resolveUnresolvedWithCoords(
            unresolved,
            coords.lat,
            coords.lng,
            coords.label ?? 'Vị trí hiện tại (GPS)',
            'gps',
          );
        }
      });
    },
    [gpsPosition, requestLocation, resolveUnresolvedWithCoords],
  );

  const hasActiveRoute = tripResponse?.status === 'planned';
  const showActiveGpsBanner =
    !mapPickTarget && !isMapInspectHintVisible && (gps.isTracking || gps.trackingStatus === 'error');
  const gpsBannerWarning = gps.isStale || gps.isInaccurate || gps.trackingStatus === 'error';
  const hasActiveSearchPanel = searchPanel.kind !== 'idle';
  const showPlaceCard =
    selectedPlace !== null && !mapPickTarget && !isManualPanelOpen && !hasActiveSearchPanel;
  const canPlanDirectionsFromPlace =
    selectedPlace !== null && hasValidCoordinates(selectedPlace.lat, selectedPlace.lng);
  const canAddPlaceToRoute =
    canPlanDirectionsFromPlace &&
    !(selectedPlace.origin === 'route_stop' && hasActiveRoute);
  const isDirectionsLocating =
    selectedPlace !== null &&
    directionsState.status === 'locating' &&
    directionsState.placeId === selectedPlace.id;
  const isDirectionsError =
    selectedPlace !== null &&
    directionsState.status === 'error' &&
    directionsState.placeId === selectedPlace.id;
  const isDirectionsEmphasized =
    selectedPlace !== null && emphasizedDirectionsPlaceId === selectedPlace.id;

  const placeCardNotice = !canPlanDirectionsFromPlace ? null : placeCardAddNotice ? (
    <div
      role="alert"
      aria-label="Giới hạn điểm dừng"
      className="rounded-xl border border-warning-border bg-warning-soft px-3 py-2 text-body font-medium text-warning"
    >
      {placeCardAddNotice}
    </div>
  ) : isDirectionsLocating ? (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-2 rounded-xl border border-brand-border bg-brand-soft px-3 py-2 text-body text-brand"
    >
      <p className="min-w-0 font-medium">Đang lấy vị trí GPS hiện tại...</p>
      <button
        type="button"
        onClick={handleCancelDirectionsGps}
        className="min-h-11 shrink-0 rounded-lg border border-brand-border bg-surface px-3 text-body font-semibold text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
      >
        Hủy
      </button>
    </div>
  ) : isDirectionsError ? (
    <div
      role="alert"
      aria-label="Lỗi định vị GPS"
      className="space-y-2 rounded-xl border border-danger-border bg-danger-soft p-3 text-body text-danger"
    >
      <div>
        <p className="font-semibold text-danger">{directionsState.errorMessage}</p>
        <p className="mt-0.5 text-danger">
          Đích đến vẫn được giữ nguyên. Bạn có thể thử lại GPS hoặc chọn điểm xuất phát trên bản đồ.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void handleDirectionsFromCurrentLocation()}
          className="min-h-11 rounded-lg bg-danger px-3 text-body font-semibold text-white transition hover:bg-danger-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
        >
          Thử lại GPS
        </button>
        <button
          type="button"
          onClick={handlePickDirectionsOriginOnMap}
          className="min-h-11 rounded-lg border border-danger-border bg-surface px-3 text-body font-semibold text-danger transition hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
        >
          Chọn điểm xuất phát trên bản đồ
        </button>
      </div>
    </div>
  ) : isDirectionsEmphasized ? (
    <p
      role="status"
      aria-live="polite"
      className="rounded-xl border border-brand-border bg-brand-soft px-3 py-2 text-body font-medium text-brand"
    >
      Nhấn nút bên dưới để lấy vị trí hiện tại làm điểm xuất phát.
    </p>
  ) : null;

  const placeCardActions =
    canPlanDirectionsFromPlace && !isDirectionsError ? (
      <>
        <button
          type="button"
          onClick={() => void handleDirectionsFromCurrentLocation()}
          disabled={isDirectionsLocating || isAddingStop}
          data-emphasized={isDirectionsEmphasized ? 'true' : 'false'}
          className={cn(
            'min-h-11 flex-1 basis-[180px] rounded-xl px-3.5 py-2 text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60',
            isDirectionsEmphasized
              ? 'bg-brand text-white shadow-sm hover:bg-brand-hover'
              : 'border border-brand-border bg-brand-soft text-brand hover:bg-surface-hover',
          )}
        >
          Chỉ đường từ vị trí hiện tại
        </button>
        {canAddPlaceToRoute ? (
          <button
            type="button"
            onClick={() => void handleAddSelectedPlaceToRoute()}
            disabled={isAddingStop || isDirectionsLocating}
            className="min-h-11 flex-1 basis-[160px] rounded-xl border border-line bg-surface-muted px-3.5 py-2 text-body font-semibold text-ink transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isAddingStop ? 'Đang thêm...' : 'Thêm vào lộ trình'}
          </button>
        ) : null}
      </>
    ) : null;

  const showTripSheet =
    !mapPickTarget &&
    ((!showPlaceCard && !hasActiveSearchPanel) ||
      isManualPanelOpen ||
      uiStatus === 'needs_disambiguation' ||
      (uiStatus === 'error' && !hasActiveSearchPanel) ||
      uiStatus === 'loading');

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-canvas text-ink">
      <MapCanvas
        markers={mapMarkers}
        geometry={tripResponse?.status === 'planned' ? tripResponse.geometry : null}
        routingMode={tripResponse?.status === 'planned' ? tripResponse.routing_mode : null}
        gpsPosition={gps.trackedPosition ?? gpsPosition}
        gpsUncertain={gps.isStale || gps.isInaccurate || gps.trackingStatus === 'error'}
        gpsRecenterRequest={gpsRecenterRequest}
        focusedStopId={focusedStopId}
        selectedPlace={selectedPlace}
        mapPickTarget={mapPickTarget}
        onMapPick={handleMapPick}
        onCancelMapPick={() => setMapPickTarget(null)}
        onSelectMarker={handleSelectMarker}
        onInspectMapPlace={handleInspectMapPlace}
      />

      {isMapInspectHintVisible && !mapPickTarget ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto absolute inset-x-3 top-3 z-20 mx-auto flex max-w-md items-center justify-between gap-2 rounded-xl border border-brand-border bg-surface px-3.5 py-2 text-body text-ink shadow-md backdrop-blur md:left-[448px] md:right-6"
        >
          <p className="min-w-0 font-medium text-ink">
            Chạm vào một vị trí trên bản đồ để xem địa điểm.
          </p>
          <button
            type="button"
            onClick={() => setIsMapInspectHintVisible(false)}
            className="min-h-11 shrink-0 rounded-lg border border-line bg-surface-muted px-3 text-body font-semibold text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Đóng
          </button>
        </div>
      ) : null}

      {showActiveGpsBanner ? (
        <div
          role="status"
          className={cn(
            'pointer-events-auto absolute top-3 left-3 right-3 z-20 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-body shadow-md backdrop-blur md:right-auto md:max-w-sm',
            gpsBannerWarning
              ? 'border-warning-border bg-warning-soft text-warning'
              : 'border-line bg-surface text-ink',
          )}
        >
          <div className="min-w-0">
            <p className="truncate font-semibold">
              {gps.trackingError
                ? gps.trackingError
                : gps.trackedPosition
                  ? `GPS · ${new Date(gps.trackedPosition.timestamp).toLocaleTimeString('vi-VN', {
                      timeZone: 'Asia/Ho_Chi_Minh',
                    })} · Sai số khoảng ${Math.ceil(gps.trackedPosition.accuracy)} m`
                  : 'Đang chờ tín hiệu GPS...'}
            </p>
            {gps.isStale || gps.isInaccurate ? (
              <p className="truncate text-body">
                {gps.isStale ? 'Vị trí đã cũ' : ''}
                {gps.isStale && gps.isInaccurate ? ' · ' : ''}
                {gps.isInaccurate ? 'Độ chính xác thấp' : ''}
              </p>
            ) : null}
          </div>
          {gps.trackedPosition ? (
            <button
              type="button"
              onClick={handleRecenterGps}
              className="min-h-11 shrink-0 rounded-lg border border-line bg-surface px-2.5 text-body font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              Về vị trí
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        style={keyboardOffsetPx > 0 ? { bottom: `${keyboardOffsetPx}px` } : undefined}
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex max-h-full flex-col justify-end gap-2 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:left-4 md:right-auto md:w-[424px] md:px-0 md:pb-4"
      >
        {showPlaceCard ? (
          <PlaceCard
            place={selectedPlace}
            onClose={handleClosePlaceCard}
            notice={placeCardNotice}
            actions={placeCardActions}
          />
        ) : null}

        {showTripSheet ? (
          <TripSheet
            uiStatus={uiStatus}
            loadingStage={loadingStage}
            tripResponse={tripResponse}
            draftStops={draftStops}
            resolvedStopSelections={resolvedStopSelections}
            errorState={errorState}
            addStopState={addStopState}
            gpsPosition={gpsPosition}
            focusedStopId={focusedStopId}
            isManualPanelOpen={isManualPanelOpen}
            isDetailOpen={isTripDetailOpen}
            onOpenDetail={handleOpenTripDetail}
            onCloseDetail={() => setIsTripDetailOpen(false)}
            onOpenManualPanel={handleOpenManualPanel}
            onCloseManualPanel={() => setIsManualPanelOpen(false)}
            onFocusStop={setFocusedStopId}
            onStartMapPick={handleStartMapPick}
            onAddCandidateStop={handleAddCandidateStop}
            onAddGpsStartStop={handleAddGpsStartStop}
            onRemoveDraftStop={removeDraftStop}
            onSetDraftStopRole={setDraftStopRole}
            onSubmitDraftStops={() => {
              cancelListening();
              dismissUnifiedSearchPanel();
              resetDirectionsFlow(true);
              setIsMapInspectHintVisible(false);
              setSelectedPlace(null);
              void submitDraftStops();
            }}
            onResolveWithCandidate={handleResolveWithCandidate}
            onResolveWithGps={handleResolveWithGps}
            onResolveAddStopWithCandidate={(candidate) => {
              void resolveAddStopWithCandidate(candidate);
            }}
            onSelectAddStopPlacementOption={(insertIndex) => {
              void selectAddStopPlacementOption(insertIndex);
            }}
            onRetryAddStop={() => {
              void retryAddStop();
            }}
            onDismissAddStopState={dismissAddStopState}
            onRetry={() => void retryLastRequest()}
            onClearTrip={() => {
              cancelListening();
              dismissUnifiedSearchPanel();
              resetDirectionsFlow(true);
              setMapPickTarget(null);
              setIsMapInspectHintVisible(false);
              setSelectedPlace(null);
              setIsTripDetailOpen(false);
              clearTrip();
            }}
          />
        ) : null}

        <PromptBar
          promptText={promptText}
          onPromptChange={handlePromptChange}
          onSubmitPrompt={handleSubmitPrompt}
          uiStatus={uiStatus}
          loadingStage={loadingStage}
          gps={gps}
          onToggleGps={handleToggleGps}
          onRecenterGps={handleRecenterGps}
          isSpeechSupported={isSpeechSupported}
          speechStatus={speechStatus}
          speechError={speechError}
          useBrowserFallback={useBrowserFallback}
          onToggleSpeech={handleToggleSpeech}
          isManualPanelOpen={isManualPanelOpen}
          onToggleManualPanel={handleToggleManualPanel}
          healthStatus={healthStatus}
          searchPanel={searchPanel}
          isPlaceSearching={isPlaceSearching}
          isAddingStop={isAddingStop}
          onSelectSearchCandidate={selectUnifiedCandidate}
          onChoosePlaceSearch={() => void choosePlaceSearchFromAmbiguous()}
          onChooseRoutePlan={chooseRoutePlanFromAmbiguous}
          onChoosePlaceFromNoRoute={() => void choosePlaceSearchFromNoRoute()}
          onOpenManualFromSearch={handleOpenManualPanel}
          onRetryPlaceSearch={() => void retryUnifiedSearch()}
          onPickPlaceOnMap={handlePickPlaceOnMap}
          onDismissSearchPanel={dismissUnifiedSearchPanel}
        />
      </div>
    </main>
  );
}

export function App(): JSX.Element {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);

  useEffect(() => {
    const handlePopState = (): void => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  if (pathname === '/day' || pathname === '/day/' || pathname.startsWith('/shared/')) {
    return (
      <Suspense
        fallback={
          <main className="flex min-h-dvh items-center justify-center bg-canvas p-4 text-body text-muted">
            Đang tải lịch trình...
          </main>
        }
      >
        {pathname.startsWith('/shared/') ? (
          <PublicSharedPage token={pathname.slice('/shared/'.length)} />
        ) : (
          <DayPlannerPage />
        )}
      </Suspense>
    );
  }

  if (isAdminLogsRoute(pathname)) {
    return (
      <Suspense
        fallback={
          <main className="flex min-h-dvh items-center justify-center bg-canvas p-4 text-body text-muted">
            Đang tải trình điều tra log...
          </main>
        }
      >
        <AdminLogsPage />
      </Suspense>
    );
  }

  return <StopraMapShell />;
}
