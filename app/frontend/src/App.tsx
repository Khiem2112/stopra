import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { MapCanvas } from './components/MapCanvas';
import { PromptBar } from './components/PromptBar';
import { TripSheet } from './components/TripSheet';
import { GpsTrackingControls } from './components/GpsTrackingControls';
import { useGeolocation } from './hooks/useGeolocation';
import { usePlanTrip } from './hooks/usePlanTrip';
import { useSpeechPrompt } from './hooks/useSpeechPrompt';
import type { CoordinateInput, PlaceCandidate, UnresolvedStopInfo } from './types/trip';

const ADMIN_LOGS_PATH = '/admin/logs';

const DayPlannerPage = lazy(() => import('./components/DayPlannerPage').then((module) => ({ default: module.DayPlannerPage })));
const PublicSharedPage = lazy(() => import('./components/PublicSharedPage').then((module) => ({ default: module.PublicSharedPage })));

const AdminLogsPage = lazy(() =>
  import('./components/AdminLogsPage').then((module) => ({
    default: module.AdminLogsPage,
  })),
);

function isAdminLogsRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === ADMIN_LOGS_PATH;
}

function StopraMapShell() {
  const gps = useGeolocation();
  const [gpsRecenterRequest, setGpsRecenterRequest] = useState<CoordinateInput & { nonce: number }>();
  const {
    position: gpsPosition,
    status: gpsStatus,
    error: gpsError,
    requestLocation,
    clearLocation,
  } = gps;
  const latestGpsPosition = useRef(gpsPosition);
  useEffect(() => { latestGpsPosition.current = gpsPosition; }, [gpsPosition]);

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
    clearTrip,
  } = usePlanTrip();

  const handleToggleGps = useCallback((): void => {
    if (gpsPosition) {
      clearLocation();
      return;
    }
    void requestLocation();
  }, [clearLocation, gpsPosition, requestLocation]);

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
    startListening((transcript) => {
      void submitPrompt(transcript, latestGpsPosition.current);
    });
  }, [cancelListening, cancelPlanRequest, speechStatus, startListening,
    stopListening, submitPrompt]);

  const handleSubmitPrompt = useCallback(
    (overridePrompt?: string): void => {
      cancelListening();
      void submitPrompt(overridePrompt, gpsPosition);
    },
    [cancelListening, gpsPosition, submitPrompt],
  );

  const handleToggleManualPanel = useCallback((): void => {
    setIsManualPanelOpen(!isManualPanelOpen);
  }, [isManualPanelOpen, setIsManualPanelOpen]);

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

  const showSamplePrompts =
    uiStatus === 'idle' && draftStops.length === 0 && !isManualPanelOpen;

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
        mapPickTarget={mapPickTarget}
        onMapPick={handleMapPick}
        onCancelMapPick={() => setMapPickTarget(null)}
        onSelectMarker={setFocusedStopId}
      />

      <div className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-between p-3 md:w-[432px] md:justify-start md:gap-3 md:p-4">
        <div className="pointer-events-auto min-h-0 max-h-[45dvh] overflow-y-auto overscroll-contain md:max-h-none md:overflow-visible">
          <a href="/day" className="mb-2 inline-flex min-h-11 items-center rounded-lg bg-surface px-4 font-semibold text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring">Du lịch một ngày và lịch sử</a>
          <PromptBar
            promptText={promptText}
            onPromptChange={setPromptText}
            onSubmitPrompt={handleSubmitPrompt}
            uiStatus={uiStatus}
            loadingStage={loadingStage}
            gpsPosition={gpsPosition}
            gpsStatus={gpsStatus}
            gpsError={gpsError}
            onToggleGps={handleToggleGps}
            isSpeechSupported={isSpeechSupported}
            speechStatus={speechStatus}
            speechError={speechError}
            useBrowserFallback={useBrowserFallback}
            onToggleSpeech={handleToggleSpeech}
            isManualPanelOpen={isManualPanelOpen}
            onToggleManualPanel={handleToggleManualPanel}
            healthStatus={healthStatus}
            showSamplePrompts={showSamplePrompts}
          />
          <GpsTrackingControls gps={gps} onRecenter={() => {
            const fix = gps.trackedPosition ?? gpsPosition;
            if (fix) setGpsRecenterRequest({ lat: fix.lat, lng: fix.lng, nonce: Date.now() });
          }} />
        </div>

        <div className="pointer-events-none md:min-h-0 md:flex-1">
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
            onOpenManualPanel={() => setIsManualPanelOpen(true)}
            onCloseManualPanel={() => setIsManualPanelOpen(false)}
            onFocusStop={setFocusedStopId}
            onStartMapPick={setMapPickTarget}
            onAddCandidateStop={handleAddCandidateStop}
            onAddGpsStartStop={handleAddGpsStartStop}
            onRemoveDraftStop={removeDraftStop}
            onSetDraftStopRole={setDraftStopRole}
            onSubmitDraftStops={() => {
              cancelListening();
              void submitDraftStops();
            }}
            onResolveWithCandidate={handleResolveWithCandidate}
            onResolveWithGps={handleResolveWithGps}
            onRetry={() => void retryLastRequest()}
            onClearTrip={() => {
              cancelListening();
              clearTrip();
            }}
          />
        </div>
      </div>
    </main>
  );
}

export function App() {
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
    return <Suspense fallback={<main className="flex min-h-dvh items-center justify-center bg-canvas p-4 text-body text-muted">Đang tải lịch trình...</main>}>
      {pathname.startsWith('/shared/') ? <PublicSharedPage token={pathname.slice('/shared/'.length)} /> : <DayPlannerPage />}
    </Suspense>;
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
