import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { MapCanvas } from './components/MapCanvas';
import { PlaceCard } from './components/PlaceCard';
import { PromptBar } from './components/PromptBar';
import { TripSheet } from './components/TripSheet';
import { useGeolocation } from './hooks/useGeolocation';
import { usePlanTrip } from './hooks/usePlanTrip';
import { useSpeechPrompt } from './hooks/useSpeechPrompt';
import { useUnifiedSearch } from './hooks/useUnifiedSearch';
import { useVisualViewportOffset } from './hooks/useVisualViewportOffset';
import { cn } from './lib/cn';
import { createSelectedPlaceFromStopMarker } from './lib/mapPlace';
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

function StopraMapShell(): JSX.Element {
  const gps = useGeolocation();
  const [gpsRecenterRequest, setGpsRecenterRequest] = useState<CoordinateInput & { nonce: number }>();
  const [selectedPlace, setSelectedPlace] = useState<SelectedPlace | null>(null);
  const [isTripDetailOpen, setIsTripDetailOpen] = useState(false);
  const [isMapInspectHintVisible, setIsMapInspectHintVisible] = useState(false);
  const keyboardOffsetPx = useVisualViewportOffset();

  const {
    position: gpsPosition,
    requestLocation,
    clearLocation,
  } = gps;
  const latestGpsPosition = useRef(gpsPosition);
  useEffect(() => {
    latestGpsPosition.current = gpsPosition;
  }, [gpsPosition]);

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
    addDraftStopFromGps,
    addDraftStopFromMap,
    removeDraftStop,
    setDraftStopRole,
    resolveUnresolvedWithCandidate,
    resolveUnresolvedWithCoords,
    retryLastRequest,
    dismissError,
    clearTrip,
  } = usePlanTrip();

  const handleSelectUnifiedPlace = useCallback(
    (place: SelectedPlace): void => {
      setFocusedStopId(null);
      setIsTripDetailOpen(false);
      setIsManualPanelOpen(false);
      setIsMapInspectHintVisible(false);
      dismissError();
      setSelectedPlace(place);
    },
    [dismissError, setFocusedStopId, setIsManualPanelOpen],
  );

  const handlePlanRouteFromUnifiedSearch = useCallback(
    async (prompt: string): Promise<void> => {
      setSelectedPlace(null);
      setIsMapInspectHintVisible(false);
      await submitPrompt(prompt, latestGpsPosition.current);
    },
    [submitPrompt],
  );

  const unifiedSearch = useUnifiedSearch({
    hasActiveRoute: tripResponse?.status === 'planned',
    onSelectPlace: handleSelectUnifiedPlace,
    onPlanRoute: handlePlanRouteFromUnifiedSearch,
  });

  const {
    panel: searchPanel,
    isSearching: isPlaceSearching,
    handleInputChange: handleUnifiedInputChange,
    submitQuery: submitUnifiedQuery,
    selectCandidate: selectUnifiedCandidate,
    choosePlaceSearchFromAmbiguous,
    chooseRoutePlanFromAmbiguous,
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
      setPromptText(rawText);
      setIsMapInspectHintVisible(false);
      void submitUnifiedQuery(rawText);
    },
    [cancelListening, cancelPlanRequest, setPromptText, submitUnifiedQuery],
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
    startListening((transcript) => {
      handleUnifiedSubmit(transcript, 'voice');
    });
  }, [
    cancelListening,
    cancelPlanRequest,
    cancelUnifiedSearch,
    handleUnifiedSubmit,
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
    setSelectedPlace(null);
    setIsTripDetailOpen(false);
    setIsManualPanelOpen(false);
    setIsMapInspectHintVisible(true);
  }, [dismissUnifiedSearchPanel, setIsManualPanelOpen]);

  const handleToggleManualPanel = useCallback((): void => {
    const nextOpen = !isManualPanelOpen;
    setIsManualPanelOpen(nextOpen);
    if (nextOpen) {
      dismissUnifiedSearchPanel();
      setIsMapInspectHintVisible(false);
      setSelectedPlace(null);
      setIsTripDetailOpen(false);
    }
  }, [dismissUnifiedSearchPanel, isManualPanelOpen, setIsManualPanelOpen]);

  const handleOpenManualPanel = useCallback((): void => {
    dismissUnifiedSearchPanel();
    setIsMapInspectHintVisible(false);
    setSelectedPlace(null);
    setIsTripDetailOpen(false);
    setIsManualPanelOpen(true);
  }, [dismissUnifiedSearchPanel, setIsManualPanelOpen]);

  const handleStartMapPick = useCallback(
    (target: MapPickTarget): void => {
      setSelectedPlace(null);
      setMapPickTarget(target);
    },
    [setMapPickTarget],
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

  const handleMapPick = useCallback(
    (lat: number, lng: number): void => {
      if (!mapPickTarget) {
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
      mapPickTarget,
      resolveUnresolvedWithCoords,
      setIsManualPanelOpen,
      setMapPickTarget,
      tripResponse,
    ],
  );

  const handleInspectMapPlace = useCallback(
    (place: SelectedPlace): void => {
      if (mapPickTarget) {
        return;
      }
      dismissUnifiedSearchPanel();
      setIsMapInspectHintVisible(false);
      setFocusedStopId(null);
      setIsTripDetailOpen(false);
      setSelectedPlace(place);
    },
    [dismissUnifiedSearchPanel, mapPickTarget, setFocusedStopId],
  );

  const handleSelectMarker = useCallback(
    (stopId: string): void => {
      if (mapPickTarget) {
        return;
      }
      dismissUnifiedSearchPanel();
      setIsMapInspectHintVisible(false);
      setFocusedStopId(stopId);
      const marker = mapMarkers.find((item) => item.id === stopId);
      if (marker) {
        setIsTripDetailOpen(false);
        setSelectedPlace(createSelectedPlaceFromStopMarker(marker));
      }
    },
    [dismissUnifiedSearchPanel, mapMarkers, mapPickTarget, setFocusedStopId],
  );

  const handleClosePlaceCard = useCallback((): void => {
    if (selectedPlace?.origin === 'route_stop') {
      setFocusedStopId(null);
    }
    setSelectedPlace(null);
  }, [selectedPlace, setFocusedStopId]);

  const handleOpenTripDetail = useCallback((): void => {
    setSelectedPlace(null);
    setIsTripDetailOpen(true);
  }, []);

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

  const showActiveGpsBanner =
    !mapPickTarget && !isMapInspectHintVisible && (gps.isTracking || gps.trackingStatus === 'error');
  const gpsBannerWarning = gps.isStale || gps.isInaccurate || gps.trackingStatus === 'error';
  const hasActiveSearchPanel = searchPanel.kind !== 'idle';
  const showPlaceCard =
    selectedPlace !== null && !mapPickTarget && !isManualPanelOpen && !hasActiveSearchPanel;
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
          <PlaceCard place={selectedPlace} onClose={handleClosePlaceCard} />
        ) : null}

        {showTripSheet ? (
          <TripSheet
            uiStatus={uiStatus}
            loadingStage={loadingStage}
            tripResponse={tripResponse}
            draftStops={draftStops}
            resolvedStopSelections={resolvedStopSelections}
            errorState={errorState}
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
              setIsMapInspectHintVisible(false);
              setSelectedPlace(null);
              void submitDraftStops();
            }}
            onResolveWithCandidate={handleResolveWithCandidate}
            onResolveWithGps={handleResolveWithGps}
            onRetry={() => void retryLastRequest()}
            onClearTrip={() => {
              cancelListening();
              dismissUnifiedSearchPanel();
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
          onSelectSearchCandidate={selectUnifiedCandidate}
          onChoosePlaceSearch={() => void choosePlaceSearchFromAmbiguous()}
          onChooseRoutePlan={chooseRoutePlanFromAmbiguous}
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
