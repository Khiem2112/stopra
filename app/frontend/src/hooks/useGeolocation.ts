import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoordinateInput, GpsFix } from '../types/trip';

export type GeolocationStatus = 'idle' | 'locating' | 'ready' | 'error';
export type TrackingStatus = 'off' | 'locating' | 'tracking' | 'paused' | 'error';
export const GPS_STALE_MS = 30_000;
export const GPS_ACCURACY_WARNING_METERS = 100;

export type UseGeolocationResult = {
  position: CoordinateInput | null;
  status: GeolocationStatus;
  error: string | null;
  requestLocation: () => Promise<CoordinateInput | null>;
  clearLocation: () => void;
  trackedPosition: GpsFix | null;
  trackingStatus: TrackingStatus;
  trackingError: string | null;
  isTracking: boolean;
  isStale: boolean;
  isInaccurate: boolean;
  startTracking: () => void;
  stopTracking: () => void;
};

function supportError(): string | null {
  if (!window.isSecureContext) return 'GPS cần HTTPS hoặc localhost an toàn.';
  if (!navigator.geolocation) return 'Thiết bị hoặc trình duyệt không hỗ trợ GPS.';
  return null;
}

function mapGeolocationError(error: GeolocationPositionError): string {
  switch (error.code) {
    case 1: return 'Trình duyệt chưa cấp quyền GPS hoặc chính sách trang đã chặn vị trí. Hãy kiểm tra quyền rồi thử lại.';
    case 2: return 'Không xác định được tín hiệu vị trí lúc này. Hãy thử ở nơi thoáng hơn.';
    case 3: return 'Hết thời gian chờ tín hiệu GPS. Vị trí gần nhất có thể đã cũ.';
    default: return 'Không thể lấy vị trí GPS hiện tại.';
  }
}

function readFix(geoPosition: GeolocationPosition): GpsFix | null {
  const { latitude: lat, longitude: lng, accuracy } = geoPosition.coords;
  const timestamp = geoPosition.timestamp;
  if (![lat, lng, accuracy, timestamp].every(Number.isFinite) || Math.abs(lat) > 90
      || Math.abs(lng) > 180 || accuracy < 0 || timestamp < 0 || timestamp > Date.now() + 1000) {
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
      document.removeEventListener('visibilitychange', refreshVisibility);
      document.removeEventListener('freeze', handleHide);
      document.removeEventListener('resume', handleShow);
      window.removeEventListener('pagehide', handleHide);
      window.removeEventListener('pageshow', handleShow);
    };
  }, [cancelRequest, clearWatcher]);

  useEffect(() => {
    if (!isTracking) return;
    if (!foreground) { setTrackingStatus('paused'); return; }
    const unsupported = supportError();
    if (unsupported) {
      setTrackingError(unsupported);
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
        if (!fix) { setTrackingError('Trình duyệt trả vị trí không hợp lệ. Hãy thử lại.'); return; }
        setTrackedPosition((previous) => !previous || fix.timestamp >= previous.timestamp ? fix : previous);
        setNow(Date.now());
        setTrackingStatus('tracking');
        setTrackingError(null);
      }, (geoError) => {
        if (!active()) return;
        setTrackingError(mapGeolocationError(geoError));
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
    const unsupported = supportError();
    if (unsupported || !mountedRef.current) {
      if (mountedRef.current) { setStatus('error'); setError(unsupported); }
      return Promise.resolve(null);
    }
    setStatus('locating');
    setError(null);
    const generation = oneShotGeneration.current;
    return new Promise((resolve) => {
      cancelOneShot.current = () => resolve(null);
      const active = (): boolean => mountedRef.current && generation === oneShotGeneration.current;
      const finish = (next: CoordinateInput | null): void => {
        cancelOneShot.current = null;
        resolve(next);
      };
      try {
        navigator.geolocation.getCurrentPosition((value) => {
          if (!active()) return;
          const fix = readFix(value);
          if (!fix) {
            setStatus('error'); setError('Trình duyệt trả vị trí không hợp lệ. Hãy thử lại.');
            finish(null); return;
          }
          const next: CoordinateInput = { lat: fix.lat, lng: fix.lng, label: fix.label };
          setPosition(next); setStatus('ready'); setError(null); finish(next);
        }, (geoError) => {
          if (!active()) return;
          setStatus('error'); setError(mapGeolocationError(geoError)); finish(null);
        }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 });
      } catch {
        setStatus('error'); setError('Không thể lấy GPS. Hãy kiểm tra quyền vị trí.'); finish(null);
      }
    });
  }, [cancelRequest]);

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
    position, status, error, requestLocation, clearLocation, trackedPosition, trackingStatus,
    trackingError, isTracking, startTracking, stopTracking,
    isStale: trackedPosition !== null && (!foreground || trackingStatus !== 'tracking'
      || now-trackedPosition.timestamp > GPS_STALE_MS),
    isInaccurate: trackedPosition !== null && trackedPosition.accuracy > GPS_ACCURACY_WARNING_METERS,
  };
}
