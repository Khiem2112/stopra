import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGeolocation } from './useGeolocation';

type Callbacks = { success: PositionCallback; error: PositionErrorCallback | null };
let callbacks: Callbacks[];
let oneShots: Callbacks[];
let active: Set<number>;
let visibility: DocumentVisibilityState;
let geolocation: Geolocation;

function fix(timestamp = Date.now(), accuracy = 12, lat = 10.77): GeolocationPosition {
  return { timestamp, coords: { latitude: lat, longitude: 106.7, accuracy,
    altitude: null, altitudeAccuracy: null, heading: null, speed: null, toJSON: () => ({}) },
    toJSON: () => ({}) };
}
function error(code: number): GeolocationPositionError {
  return { code, message: 'test', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-27T01:00:00Z'));
  callbacks = []; oneShots = []; active = new Set(); visibility = 'visible';
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  geolocation = {
    watchPosition: vi.fn((success, failure) => {
      const id = callbacks.length;
      callbacks.push({ success, error: failure ?? null }); active.add(id); return id;
    }),
    clearWatch: vi.fn((id) => { active.delete(id); }),
    getCurrentPosition: vi.fn((success, failure) => { oneShots.push({ success, error: failure ?? null }); }),
  };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geolocation });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('foreground geolocation', () => {
  it('is opt-in, never starts duplicate active watches and ignores callbacks after stop', () => {
    const { result } = renderHook(useGeolocation, { wrapper: StrictMode });
    expect(active.size).toBe(0);
    act(() => result.current.startTracking());
    expect(active.size).toBe(1);
    act(() => result.current.startTracking());
    expect(active.size).toBe(1);
    act(() => callbacks.at(-1)?.success(fix()));
    expect(result.current.trackedPosition?.accuracy).toBe(12);
    expect(result.current.position).toBeNull();
    const old = callbacks.at(-1);
    act(() => result.current.stopTracking());
    expect(active.size).toBe(0);
    act(() => old?.success(fix()));
    expect(result.current.trackedPosition).toBeNull();
    expect(result.current.trackingStatus).toBe('off');
  });
  it('pauses on hide and pagehide, resumes with a fresh watcher and cleans up on unmount', () => {
    const { result, unmount } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    act(() => callbacks[0].success(fix()));
    act(() => { visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
    expect(active.size).toBe(0); expect(result.current.trackingStatus).toBe('paused');
    expect(result.current.isStale).toBe(true);
    act(() => callbacks[0].success(fix(Date.now(), 1, 11)));
    expect(result.current.trackedPosition?.lat).toBe(10.77);
    act(() => { visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
    expect(active.size).toBe(1);
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(active.size).toBe(0);
    act(() => window.dispatchEvent(new Event('pageshow')));
    expect(active.size).toBe(1);
    unmount(); expect(active.size).toBe(0);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(active.size).toBe(0);
  });
  it('does not resume a tracking session that the user stopped while hidden', () => {
    const { result } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    act(() => { visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
    act(() => result.current.stopTracking());
    act(() => { visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
    expect(active.size).toBe(0); expect(result.current.isTracking).toBe(false);
  });
  it('marks old or inaccurate fixes and preserves the last sample during signal errors', () => {
    const { result } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    act(() => callbacks[0].success(fix(Date.now(), 150)));
    expect(result.current.isInaccurate).toBe(true); expect(result.current.isStale).toBe(false);
    act(() => vi.advanceTimersByTime(31_000));
    expect(result.current.isStale).toBe(true);
    act(() => callbacks[0].error?.(error(3)));
    expect(result.current.trackingStatus).toBe('error'); expect(active.size).toBe(1);
    expect(result.current.trackedPosition?.accuracy).toBe(150);
    act(() => callbacks[0].success(fix()));
    expect(result.current.isStale).toBe(false); expect(result.current.trackingError).toBeNull();
  });
  it('stops on permission denial and permits an explicit retry', () => {
    const { result } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    act(() => callbacks[0].error?.(error(1)));
    expect(active.size).toBe(0); expect(result.current.isTracking).toBe(false);
    expect(result.current.trackingError).toContain('quyền');
    act(() => result.current.startTracking()); expect(active.size).toBe(1);
  });
  it.each([false, true])('handles secure-context/support failure (unsupported=%s)', (unsupported) => {
    if (unsupported) Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
    else vi.stubGlobal('isSecureContext', false);
    const { result } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    expect(active.size).toBe(0); expect(result.current.trackingStatus).toBe('error');
    expect(result.current.trackingError).not.toBeNull();
  });
  it('rejects invalid coordinates and never replaces a newer fix with an older one', () => {
    const { result } = renderHook(useGeolocation);
    act(() => result.current.startTracking());
    act(() => callbacks[0].success(fix(Date.now(), 2, Number.NaN)));
    expect(result.current.trackedPosition).toBeNull();
    act(() => callbacks[0].success(fix()));
    act(() => callbacks[0].success(fix(Date.now()-1000, 2, 11)));
    expect(result.current.trackedPosition?.lat).toBe(10.77);
  });
  it('retains one-shot origin semantics without sending live metadata into API inputs', async () => {
    const { result } = renderHook(useGeolocation);
    let pending: Promise<unknown> = Promise.resolve();
    act(() => { pending = result.current.requestLocation(); });
    act(() => oneShots[0].success(fix()));
    expect(await pending).toEqual({ lat: 10.77, lng: 106.7, label: 'Vị trí hiện tại (GPS)' });
    act(() => result.current.startTracking());
    act(() => callbacks[0].success(fix(Date.now(), 4, 11)));
    expect(result.current.position?.lat).toBe(10.77);
    expect(result.current.trackedPosition?.lat).toBe(11);
  });
  it('settles cancelled one-shot promises and ignores old responses after clear/unmount', async () => {
    const { result, unmount } = renderHook(useGeolocation);
    let pending: Promise<unknown> = Promise.resolve();
    act(() => { pending = result.current.requestLocation(); });
    act(() => result.current.clearLocation());
    expect(await pending).toBeNull();
    act(() => oneShots[0].success(fix())); expect(result.current.position).toBeNull();
    act(() => { pending = result.current.requestLocation(); });
    unmount(); expect(await pending).toBeNull();
    act(() => oneShots[1].success(fix()));
  });
});
