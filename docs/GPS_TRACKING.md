# Foreground GPS in Stopra

Researched and implemented on 2026-11-27 at the user's request.

## Technical basis

The Geolocation API requires a secure context and location permission. Browser permission does not guarantee that operating-system location services are enabled. `watchPosition` reports position changes rather than providing fixed-interval updates. `enableHighAccuracy` is a hint, can consume more battery, and does not guarantee a small error radius. `timeout` excludes time spent waiting for the user to grant permission. See the [W3C Recommendation dated 2026-03-24](https://www.w3.org/TR/2026/REC-geolocation-20260324/) and [MDN watchPosition documentation](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition).

W3C specifies updates for active, visible documents. Browsers may also freeze or discard background pages, stopping timers and callbacks. Service workers, `setInterval`, and PWA installation cannot guarantee GPS with a locked screen. See [Chrome Page Lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api).

## Selected approach

- Extend `useGeolocation`; do not add MapLibre's `GeolocateControl`, which would own another watcher.
- Separate one-shot `position`, used to select the start, from `trackedPosition`, used only for the marker. Movement does not change the form, pins, plan, or trigger network requests.
- Create a watcher only when the user opts in and the document is visible. High accuracy, a 10-second timeout, and a maximum cached age of 5 seconds are engineering choices for foreground use, not device service guarantees.
- Stop immediately when the page becomes hidden, receives `pagehide` or `freeze`, the user disables tracking, or the component unmounts. Use a generation ID to prevent callbacks from old watchers updating state after cancellation. `pageshow`/`resume` restart tracking only if it remains enabled.
- Retain each fix's timestamp and accuracy. Warn above 100 m of error; mark fixes stale after 30 seconds or when no new fix exists after resume/error. These are Stopra display rules. A stationary user may receive no new callback; the stale label describes data age, not proof of movement or GPS loss.
- Permission denial disables tracking and allows an explicit retry. Timeouts or signal loss retain the last fix with a warning; the map and plan remain usable. Reject coordinates outside WGS84 bounds, NaN, negative accuracy, and invalid timestamps.
- The GPS recenter button moves the map once. GPS callbacks do not call `flyTo`/`easeTo`, so they do not override manual pan/zoom.
- `getCurrentPosition` has no cancellation API. On clearing, unmounting, or a new request, invalidate callbacks and resolve the old promise as `null` to prevent delayed destination selection.

## Verification

Vitest uses a Geolocation stub to check StrictMode, a single watcher, stop/restart, hidden/visible states, `pagehide`/`pageshow`, obsolete callbacks, permissions, timeouts, stale/inaccurate fixes, invalid coordinates, and one-shot GPS. Stub tests do not replace real-device GPS testing.

Headless Python Playwright at `localhost:5173` also checked the mobile UI, one watcher, accuracy updates, recentering, stopping, unchanged prompts, and no POST requests from live GPS. No JavaScript or browser-console errors were observed. The control panel has a height limit and independent scrolling on mobile to preserve an interactive map area. Rerun with `script/qa/test_local_webapp.py --scenario gps`. Results are in `data/testing/webapp/`.

On a phone over HTTPS, test granting/denying permission, repeated toggles, walking to change position, switching tabs, locking/unlocking the screen, toggling OS location services, and manual pan/zoom followed by recentering. After a discarded tab or page reload, require users to enable tracking again rather than restoring it automatically from `localStorage`.

The scope excludes trail storage, live location sharing, arrival detection, automatic rerouting, and a native app.
