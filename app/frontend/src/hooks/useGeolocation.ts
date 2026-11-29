import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoordinateInput, GpsFix } from '../types/trip';

export type GeolocationStatus = 'idle' | 'locating' | 'ready' | 'error';
export type TrackingStatus = 'off' | 'locating' | 'tracking' | 'paused' | 'error';
export type OneShotLocationErrorReason =
  | 'insecure_context'
  | 'unsupported'
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'invalid_coordinates'
  | 'unknown';

export type OneShotLocationResult =
  | { status: 'success'; position: CoordinateInput }
  | { status: 'cancelled' }
  | { status: 'error'; reason: OneShotLocationErrorReason; message: string };

export const GPS_STALE_MS = 30_000;
export const GPS_ACCURACY_WARNING_METERS = 100;

export type UseGeolocationResult = {
  position: CoordinateInput | null;
  status: GeolocationStatus;
  error: string | null;
  requestLocation: () => Promise<CoordinateInput | null>;
  clearLocation: () => void;
  requestCurrentPosition: () => Promise<OneShotLocationResult>;
  cancelCurrentPosition: () => void;
  trackedPosition: GpsFix | null;
  trackingStatus: TrackingStatus;
  trackingError: string | null;
  isTracking: boolean;
  isStale: boolean;
  isInaccurate: boolean;
  startTracking: () => void;
  stopTracking: () => void;
};

function checkSupportError(): {
  reason: 'insecure_context' | 'unsupported';
  message: string;
} | null {
  if (!window.isSecureContext) {
    return {
      reason: 'insecure_context',
      message: 'Tính năng định vị yêu cầu kết nối bảo mật (HTTPS).',
    };
  }
  if (!navigator.geolocation) {
    return {
      reason: 'unsupported',
      message: 'Thiết bị hoặc trình duyệt không hỗ trợ định vị.',
    };
  }
  return null;
}

function mapGeolocationErrorDetail(error: GeolocationPositionError): {
  reason: OneShotLocationErrorReason;
  message: string;
} {
  switch (error.code) {
    case 1:
      return {
        reason: 'permission_denied',
        message:
          'Chưa có quyền truy cập vị trí. Hãy bật quyền vị trí trong trình duyệt rồi thử lại.',
      };
    case 2:
      return {
        reason: 'position_unavailable',
        message: 'Không xác định được tín hiệu vị trí lúc này. Hãy thử ở nơi thoáng hơn.',
      };
    case 3:
      return {
        reason: 'timeout',
        message: 'Hết thời gian chờ tín hiệu GPS. Vị trí gần nhất có thể đã cũ.',
      };
    default:
      return {
        reason: 'unknown',
        message: 'Không thể lấy vị trí GPS hiện tại.',
      };
  }
}

function readFix(geoPosition: GeolocationPosition): GpsFix | null {
  if (!geoPosition || !geoPosition.coords) {
    return null;
  }
  const { latitude: lat, longitude: lng, accuracy } = geoPosition.coords;
  const timestamp = geoPosition.timestamp;
  if (
    ![lat, lng, accuracy, timestamp].every(Number.isFinite) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180 ||
    accuracy < 0 ||
    timestamp < 0 ||
    timestamp > Date.now() + 1000
  ) {
    return null;
  }
  return { lat, lng, accuracy, timestamp, label: 'Vị trí hiện tại (GPS)' };
}

export function useGeolocation(): UseGeolocationResult {
  const [position, setPosition] = useState<CoordinateInput | null>(null);
  const [status, setStatus] = useState<GeolocationStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [trackedPosition, setTrackedPosition] = useState<GpsFix | null>(null);
  const [isTracking, setIsTracking] = useState(false);
  const [trackingRequest, setTrackingRequest] = useState(0);
  const [trackingStatus, setTrackingStatus] = useState<TrackingStatus>('off');
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [foreground, setForeground] = useState(document.visibilityState === 'visible');
  const [now, setNow] = useState(Date.now);
  const mountedRef = useRef(false);
  const watchRef = useRef<number | null>(null);
  const watchGeneration = useRef(0);
  const oneShotGeneration = useRef(0);
  const cancelOneShot = useRef<(() => void) | null>(null);
  const currentPositionGeneration = useRef(0);
  const cancelCurrentPositionPending = useRef<(() => void) | null>(null);

  const clearWatcher = useCallback((): void => {
    watchGeneration.current += 1;
    if (watchRef.current !== null) navigator.geolocation?.clearWatch(watchRef.current);
    watchRef.current = null;
  }, []);

  const cancelRequest = useCallback((): void => {
    oneShotGeneration.current += 1;
    cancelOneShot.current?.();
    cancelOneShot.current = null;
  }, []);

  const cancelCurrentPosition = useCallback((): void => {
    currentPositionGeneration.current += 1;
    cancelCurrentPositionPending.current?.();
    cancelCurrentPositionPending.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let pageActive = true;
    const refreshVisibility = (): void => {
      const visible = pageActive && document.visibilityState === 'visible';
      if (!visible) clearWatcher();
      setForeground(visible);
      setNow(Date.now());
    };
    const handleHide = (): void => { pageActive = false; refreshVisibility(); };
    const handleShow = (): void => { pageActive = true; refreshVisibility(); };
    document.addEventListener('visibilitychange', refreshVisibility);
    document.addEventListener('freeze', handleHide);
    document.addEventListener('resume', handleShow);
    window.addEventListener('pagehide', handleHide);
    window.addEventListener('pageshow', handleShow);
    return () => {
      mountedRef.current = false;
      clearWatcher();
      cancelRequest();
      cancelCurrentPosition();
      document.removeEventListener('visibilitychange', refreshVisibility);
      document.removeEventListener('freeze', handleHide);
      document.removeEventListener('resume', handleShow);
      window.removeEventListener('pagehide', handleHide);
      window.removeEventListener('pageshow', handleShow);
    };
  }, [cancelCurrentPosition, cancelRequest, clearWatcher]);

  useEffect(() => {
    if (!isTracking) return;
    if (!foreground) { setTrackingStatus('paused'); return; }
    const unsupported = checkSupportError();
    if (unsupported) {
      setTrackingError(unsupported.message);
      setTrackingStatus('error');
      setIsTracking(false);
      return;
    }
    clearWatcher();
    const generation = watchGeneration.current;
    const active = (): boolean => mountedRef.current && generation === watchGeneration.current
      && document.visibilityState === 'visible';
    setTrackingStatus('locating');
    setTrackingError(null);
    try {
      watchRef.current = navigator.geolocation.watchPosition((value) => {
        if (!active()) return;
        const fix = readFix(value);
        if (!fix) { setTrackingError('Không xác định được vị trí chính xác. Vui lòng thử lại.'); return; }
        setTrackedPosition((previous) => !previous || fix.timestamp >= previous.timestamp ? fix : previous);
        setNow(Date.now());
        setTrackingStatus('tracking');
        setTrackingError(null);
      }, (geoError) => {
        if (!active()) return;
        setTrackingError(mapGeolocationErrorDetail(geoError).message);
        setTrackingStatus('error');
        if (geoError.code === 1) {
          clearWatcher();
          setIsTracking(false);
        }
      }, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 5_000 });
    } catch {
      clearWatcher();
      setIsTracking(false);
      setTrackingStatus('error');
      setTrackingError('Không thể bắt đầu GPS. Hãy kiểm tra quyền vị trí rồi thử lại.');
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { clearWatcher(); window.clearInterval(timer); };
  }, [clearWatcher, foreground, isTracking, trackingRequest]);

  const requestLocation = useCallback((): Promise<CoordinateInput | null> => {
    cancelRequest();
    const unsupported = checkSupportError();
    if (unsupported || !mountedRef.current) {
      if (mountedRef.current && unsupported) { setStatus('error'); setError(unsupported.message); }
      return Promise.resolve(null);
    }
    setStatus('locating');
    setError(null);
    const generation = oneShotGeneration.current;
    return new Promise((resolve) => {
      cancelOneShot.current = () => resolve(null);
      const active = (): boolean => mountedRef.current && generation === oneShotGeneration.current;
      const finish = (next: CoordinateInput | null): void => {
        if (generation === oneShotGeneration.current) {
          cancelOneShot.current = null;
        }
        resolve(next);
      };
      try {
        navigator.geolocation.getCurrentPosition((value) => {
          if (!active()) return;
          const fix = readFix(value);
          if (!fix) {
            setStatus('error'); setError('Không xác định được vị trí chính xác. Vui lòng thử lại.');
            finish(null); return;
          }
          const next: CoordinateInput = { lat: fix.lat, lng: fix.lng, label: fix.label };
          setPosition(next); setStatus('ready'); setError(null); finish(next);
        }, (geoError) => {
          if (!active()) return;
          setStatus('error'); setError(mapGeolocationErrorDetail(geoError).message); finish(null);
        }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 });
      } catch {
        setStatus('error'); setError('Không thể lấy GPS. Hãy kiểm tra quyền vị trí.'); finish(null);
      }
    });
  }, [cancelRequest]);

  // Acquire a standalone one-shot coordinate without coupling to live tracking or shared prompt GPS state.
  const requestCurrentPosition = useCallback((): Promise<OneShotLocationResult> => {
    cancelCurrentPosition();
    if (!mountedRef.current) {
      return Promise.resolve({ status: 'cancelled' });
    }
    const unsupported = checkSupportError();
    if (unsupported) {
      return Promise.resolve({
        status: 'error',
        reason: unsupported.reason,
        message: unsupported.message,
      });
    }
    const generation = currentPositionGeneration.current;
    return new Promise<OneShotLocationResult>((resolve) => {
      cancelCurrentPositionPending.current = () => resolve({ status: 'cancelled' });
      const active = (): boolean =>
        mountedRef.current && generation === currentPositionGeneration.current;
      const finish = (outcome: OneShotLocationResult): void => {
        if (generation === currentPositionGeneration.current) {
          cancelCurrentPositionPending.current = null;
        }
        resolve(outcome);
      };
      try {
        navigator.geolocation.getCurrentPosition(
          (value) => {
            if (!active()) return;
            const fix = readFix(value);
            if (!fix) {
              finish({
                status: 'error',
                reason: 'invalid_coordinates',
                message: 'Không lấy được vị trí chính xác. Vui lòng thử lại hoặc chọn điểm xuất phát trên bản đồ.',
              });
              return;
            }
            finish({
              status: 'success',
              position: { lat: fix.lat, lng: fix.lng, label: fix.label },
            });
          },
          (geoError) => {
            if (!active()) return;
            const detail = mapGeolocationErrorDetail(geoError);
            finish({ status: 'error', reason: detail.reason, message: detail.message });
          },
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 },
        );
      } catch {
        finish({
          status: 'error',
          reason: 'unknown',
          message: 'Không thể lấy vị trí GPS. Hãy kiểm tra quyền vị trí rồi thử lại.',
        });
      }
    });
  }, [cancelCurrentPosition]);

  const clearLocation = useCallback((): void => {
    cancelRequest(); setPosition(null); setStatus('idle'); setError(null);
  }, [cancelRequest]);

  const startTracking = useCallback((): void => {
    clearWatcher(); setTrackedPosition(null); setNow(Date.now());
    setTrackingError(null); setTrackingStatus('locating');
    setForeground(document.visibilityState === 'visible'); setIsTracking(true);
    setTrackingRequest((value) => value + 1);
  }, [clearWatcher]);

  const stopTracking = useCallback((): void => {
    clearWatcher(); setIsTracking(false); setTrackedPosition(null);
    setTrackingStatus('off'); setTrackingError(null);
  }, [clearWatcher]);

  return {
    position, status, error, requestLocation, clearLocation, requestCurrentPosition,
    cancelCurrentPosition, trackedPosition, trackingStatus, trackingError, isTracking,
    startTracking, stopTracking,
    isStale: trackedPosition !== null && (!foreground || trackingStatus !== 'tracking'
      || now-trackedPosition.timestamp > GPS_STALE_MS),
    isInaccurate: trackedPosition !== null && trackedPosition.accuracy > GPS_ACCURACY_WARNING_METERS,
  };
}
