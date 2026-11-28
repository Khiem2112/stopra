import * as maplibregl from 'maplibre-gl';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { cn } from '../lib/cn';
import { HCMC_CENTER_LNGLAT } from '../lib/format';
import { extractPlaceFromMapClick, hasValidCoordinates } from '../lib/mapPlace';
import type { MapRenderedFeatureLike } from '../lib/mapPlace';
import type {
  CoordinateInput,
  GeoJsonLineString,
  LngLatTuple,
  MapPickTarget,
  RoutingMode,
  SelectedPlace,
  StopMarkerItem,
} from '../types/trip';

const DEFAULT_TILE_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
maplibregl.setWorkerUrl(mapLibreWorkerUrl);
const ROUTE_SOURCE_ID = 'stopra-route-source';
const ROUTE_CASING_LAYER_ID = 'stopra-route-casing';
const ROUTE_LINE_LAYER_ID = 'stopra-route-line';

const EMPTY_ROUTE_COLLECTION: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
  type: 'FeatureCollection',
  features: [],
};

const OFFLINE_FALLBACK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'stopra-offline-bg',
      type: 'background',
      paint: {
        'background-color': '#f6f7f4',
      },
    },
  ],
};

type MapCanvasProps = {
  markers: StopMarkerItem[];
  geometry: GeoJsonLineString | null;
  routingMode: RoutingMode | null;
  gpsPosition: CoordinateInput | null;
  gpsUncertain?: boolean;
  gpsRecenterRequest?: CoordinateInput & { nonce: number };
  embedded?: boolean;
  focusedStopId: string | null;
  selectedPlace?: SelectedPlace | null;
  mapPickTarget: MapPickTarget | null;
  onMapPick: (lat: number, lng: number) => void;
  onCancelMapPick: () => void;
  onSelectMarker?: (stopId: string) => void;
  onInspectMapPlace?: (place: SelectedPlace) => void;
};

function createMarkerElement(markerItem: StopMarkerItem, isFocused: boolean): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', `${markerItem.orderIndex ?? ''} ${markerItem.label}`.trim());
  button.className = cn(
    'flex h-11 min-w-11 items-center justify-center rounded-full border-2 px-2 text-body font-bold shadow-lg transition-transform focus-visible:outline-none',
    markerItem.isStart
      ? 'border-brand-border bg-brand text-white'
      : markerItem.isEnd
        ? 'border-danger-border bg-danger text-white'
        : markerItem.isResolvedDraft
          ? 'border-brand-border bg-surface text-brand'
          : 'border-white bg-brand text-white',
    isFocused ? 'scale-110 ring-4 ring-warning' : 'hover:scale-105',
  );
  button.textContent = markerItem.orderIndex !== null ? String(markerItem.orderIndex) : 'P';
  return button;
}

function createSelectedPlaceMarkerElement(place: SelectedPlace): HTMLDivElement {
  const pin = document.createElement('div');
  pin.setAttribute('role', 'img');
  pin.setAttribute('aria-label', place.name);
  pin.className =
    'flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-brand text-white shadow-lg ring-4 ring-brand-ring/50';
  const dot = document.createElement('span');
  dot.className = 'h-3 w-3 rounded-full bg-white';
  pin.appendChild(dot);
  return pin;
}

function createGpsMarkerElement(uncertain: boolean): HTMLDivElement {
  const badge = document.createElement('div');
  badge.className = cn(
    'flex h-7 items-center justify-center rounded-full border-2 border-white px-2 text-body font-bold tracking-wide shadow-md',
    uncertain ? 'bg-warning-soft text-warning' : 'bg-brand text-white',
  );
  badge.textContent = uncertain ? 'GPS gần nhất' : 'GPS';
  return badge;
}

function buildRouteFeatureCollection(
  geometry: GeoJsonLineString | null,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  if (!geometry || geometry.coordinates.length < 2) {
    return EMPTY_ROUTE_COLLECTION;
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: geometry.coordinates,
        },
      },
    ],
  };
}

function ensureRouteLayers(map: maplibregl.Map, routingMode: RoutingMode | null): void {
  if (!map.getSource(ROUTE_SOURCE_ID)) {
    map.addSource(ROUTE_SOURCE_ID, {
      type: 'geojson',
      data: EMPTY_ROUTE_COLLECTION,
    });
  }

  if (!map.getLayer(ROUTE_CASING_LAYER_ID)) {
    map.addLayer({
      id: ROUTE_CASING_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
      },
      paint: {
        'line-color': '#ffffff',
        'line-width': 8,
        'line-opacity': 0.55,
      },
    });
  }

  if (!map.getLayer(ROUTE_LINE_LAYER_ID)) {
    map.addLayer({
      id: ROUTE_LINE_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
      },
      paint: {
        'line-color': routingMode === 'fallback_haversine' ? '#f59e0b' : '#315847',
        'line-width': 4.5,
        'line-opacity': 0.95,
      },
    });
  }
}

function applyRouteStyle(
  map: maplibregl.Map,
  geometry: GeoJsonLineString | null,
  routingMode: RoutingMode | null,
): void {
  if (!map.isStyleLoaded()) {
    return;
  }

  ensureRouteLayers(map, routingMode);
  const source = map.getSource(ROUTE_SOURCE_ID);
  if (source && 'setData' in source && typeof source.setData === 'function') {
    source.setData(buildRouteFeatureCollection(geometry));
  }

  if (map.getLayer(ROUTE_LINE_LAYER_ID)) {
    const isFallback = routingMode === 'fallback_haversine';
    map.setPaintProperty(ROUTE_LINE_LAYER_ID, 'line-color', isFallback ? '#f59e0b' : '#315847');
    map.setPaintProperty(
      ROUTE_LINE_LAYER_ID,
      'line-dasharray',
      isFallback ? [2, 1.5] : undefined,
    );
  }
}

export function MapCanvas({
  markers,
  geometry,
  routingMode,
  gpsPosition,
  gpsUncertain = false,
  gpsRecenterRequest,
  embedded = false,
  focusedStopId,
  selectedPlace = null,
  mapPickTarget,
  onMapPick,
  onCancelMapPick,
  onSelectMarker,
  onInspectMapPlace,
}: MapCanvasProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const selectedPlaceMarkerRef = useRef<maplibregl.Marker | null>(null);
  const gpsMarkerRef = useRef<maplibregl.Marker | null>(null);
  const styleReadyRef = useRef(false);
  const fallbackAppliedRef = useRef(false);
  const [tileNotice, setTileNotice] = useState<string | null>(null);

  const mapPickTargetRef = useRef<MapPickTarget | null>(mapPickTarget);
  mapPickTargetRef.current = mapPickTarget;

  const onMapPickRef = useRef(onMapPick);
  onMapPickRef.current = onMapPick;

  const onSelectMarkerRef = useRef(onSelectMarker);
  onSelectMarkerRef.current = onSelectMarker;

  const onInspectMapPlaceRef = useRef(onInspectMapPlace);
  onInspectMapPlaceRef.current = onInspectMapPlace;

  const selectedPlaceRef = useRef<SelectedPlace | null>(selectedPlace);
  selectedPlaceRef.current = selectedPlace;

  const latestRouteRef = useRef<{
    geometry: GeoJsonLineString | null;
    routingMode: RoutingMode | null;
  }>({ geometry, routingMode });
  latestRouteRef.current = { geometry, routingMode };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const tileStyleUrl = import.meta.env.VITE_MAP_TILE_STYLE_URL ?? DEFAULT_TILE_STYLE_URL;
    const map = new maplibregl.Map({
      container,
      style: tileStyleUrl,
      center: HCMC_CENTER_LNGLAT,
      zoom: 12.5,
      attributionControl: false,
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    const handleStyleReady = (): void => {
      styleReadyRef.current = true;
      applyRouteStyle(map, latestRouteRef.current.geometry, latestRouteRef.current.routingMode);
    };

    const handleMapError = (): void => {
      if (!styleReadyRef.current && !fallbackAppliedRef.current) {
        fallbackAppliedRef.current = true;
        setTileNotice(
          'Không tải được nền bản đồ vector. Vẫn hiển thị được ghim và tuyến đường tọa độ.',
        );
        map.setStyle(OFFLINE_FALLBACK_STYLE);
      }
    };

    const handleMapClick = (event: maplibregl.MapMouseEvent): void => {
      if (mapPickTargetRef.current) {
        onMapPickRef.current(event.lngLat.lat, event.lngLat.lng);
        return;
      }

      if (!onInspectMapPlaceRef.current) {
        return;
      }

      let renderedFeatures: readonly MapRenderedFeatureLike[] = [];
      try {
        if (map.isStyleLoaded()) {
          renderedFeatures = map.queryRenderedFeatures(event.point) as readonly MapRenderedFeatureLike[];
        }
      } catch {
        renderedFeatures = [];
      }

      const inspected = extractPlaceFromMapClick(
        event.lngLat.lat,
        event.lngLat.lng,
        renderedFeatures,
      );
      onInspectMapPlaceRef.current(inspected);
    };

    map.on('load', handleStyleReady);
    map.on('style.load', handleStyleReady);
    map.on('error', handleMapError);
    map.on('click', handleMapClick);

    mapRef.current = map;

    return () => {
      for (const marker of stopMarkersRef.current) {
        marker.remove();
      }
      stopMarkersRef.current = [];
      selectedPlaceMarkerRef.current?.remove();
      selectedPlaceMarkerRef.current = null;
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      map.off('load', handleStyleReady);
      map.off('style.load', handleStyleReady);
      map.off('error', handleMapError);
      map.off('click', handleMapClick);
      map.remove();
      mapRef.current = null;
      styleReadyRef.current = false;
      fallbackAppliedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    map.getCanvas().style.cursor = mapPickTarget ? 'crosshair' : '';
  }, [mapPickTarget]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    if (styleReadyRef.current) {
      applyRouteStyle(map, geometry, routingMode);
    }
  }, [geometry, routingMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    for (const marker of stopMarkersRef.current) {
      marker.remove();
    }
    stopMarkersRef.current = [];

    const useNativePopup = embedded || !onInspectMapPlaceRef.current;

    for (const item of markers) {
      const element = createMarkerElement(item, focusedStopId === item.id);
      element.addEventListener('click', (event) => {
        event.stopPropagation();
        if (mapPickTargetRef.current) {
          onMapPickRef.current(item.lat, item.lng);
          return;
        }
        onSelectMarkerRef.current?.(item.id);
      });

      const marker = new maplibregl.Marker({ element }).setLngLat([item.lng, item.lat]);
      if (useNativePopup) {
        const popup = new maplibregl.Popup({ offset: 18, closeButton: false }).setText(
          item.orderIndex !== null ? `${item.orderIndex}. ${item.label}` : item.label,
        );
        marker.setPopup(popup);
      }
      marker.addTo(map);
      stopMarkersRef.current.push(marker);
    }
  }, [embedded, focusedStopId, markers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    selectedPlaceMarkerRef.current?.remove();
    selectedPlaceMarkerRef.current = null;

    if (
      !selectedPlace ||
      selectedPlace.origin === 'route_stop' ||
      !hasValidCoordinates(selectedPlace.lat, selectedPlace.lng)
    ) {
      return;
    }

    const marker = new maplibregl.Marker({
      element: createSelectedPlaceMarkerElement(selectedPlace),
    })
      .setLngLat([selectedPlace.lng, selectedPlace.lat])
      .addTo(map);
    selectedPlaceMarkerRef.current = marker;
  }, [selectedPlace]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedPlace || !hasValidCoordinates(selectedPlace.lat, selectedPlace.lng)) {
      return;
    }
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const padding = embedded
      ? { top: 32, right: 32, bottom: 32, left: 32 }
      : isMobile
        ? { top: 48, right: 24, bottom: 250, left: 24 }
        : { top: 64, right: 64, bottom: 64, left: 440 };

    const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 12.5;
    map.easeTo({
      center: [selectedPlace.lng, selectedPlace.lat],
      ...(selectedPlace.origin === 'search_result' ? { zoom: Math.max(currentZoom, 15) } : {}),
      padding,
      duration: 350,
    });
  }, [embedded, selectedPlace]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    gpsMarkerRef.current?.remove();
    gpsMarkerRef.current = null;

    if (!gpsPosition) {
      return;
    }

    const gpsMarker = new maplibregl.Marker({ element: createGpsMarkerElement(gpsUncertain) })
      .setLngLat([gpsPosition.lng, gpsPosition.lat])
      .addTo(map);
    gpsMarkerRef.current = gpsMarker;
  }, [gpsPosition, gpsUncertain]);

  useEffect(() => {
    if (!gpsRecenterRequest) return;
    mapRef.current?.easeTo({
      center: [gpsRecenterRequest.lng, gpsRecenterRequest.lat],
      zoom: 15,
      duration: 400,
    });
  }, [gpsRecenterRequest]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    const points: LngLatTuple[] = [];
    for (const item of markers) {
      points.push([item.lng, item.lat]);
    }
    if (geometry) {
      for (const coord of geometry.coordinates) {
        points.push(coord);
      }
    }

    if (points.length === 0) {
      return;
    }

    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const padding = embedded
      ? { top: 32, right: 32, bottom: 32, left: 32 }
      : isMobile
        ? { top: 72, right: 32, bottom: 190, left: 32 }
        : { top: 64, right: 64, bottom: 64, left: 450 };

    if (points.length === 1) {
      map.flyTo({ center: points[0], zoom: 14.5, padding, duration: 500 });
      return;
    }

    const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
    for (let i = 1; i < points.length; i += 1) {
      bounds.extend(points[i]);
    }
    map.fitBounds(bounds, { padding, maxZoom: 15.5, duration: 600 });
  }, [embedded, geometry, markers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedStopId) {
      return;
    }
    if (selectedPlaceRef.current?.stopId === focusedStopId) {
      return;
    }
    const target = markers.find((item) => item.id === focusedStopId);
    if (!target) {
      return;
    }
    map.easeTo({
      center: [target.lng, target.lat],
      duration: 400,
    });
  }, [focusedStopId, markers]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-canvas">
      <div
        ref={containerRef}
        className="h-full w-full"
        aria-label="Bản đồ lộ trình Thành phố Hồ Chí Minh"
      />

      {tileNotice ? (
        <div className="pointer-events-none absolute top-3 right-3 z-10 max-w-xs rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-body text-warning shadow-lg">
          {tileNotice}
        </div>
      ) : null}

      {mapPickTarget ? (
        <div className="absolute inset-x-3 top-3 z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-brand-border bg-surface px-4 py-2.5 text-body text-ink shadow-lg backdrop-blur md:left-[448px] md:right-6">
          <div className="min-w-0">
            <p className="font-semibold text-brand">
              {mapPickTarget.kind === 'directions_origin'
                ? 'Chạm vào bản đồ để chọn điểm xuất phát'
                : mapPickTarget.kind === 'add_stop_pin'
                  ? 'Chạm vào bản đồ để chọn điểm ghé mới'
                  : 'Chạm vào bản đồ để chọn vị trí'}
            </p>
            <p className="truncate text-body text-muted">
              {mapPickTarget.kind === 'directions_origin'
                ? `Điểm đến: ${mapPickTarget.destination.name}`
                : mapPickTarget.kind === 'add_stop_pin'
                  ? `Đang chọn cho: ${mapPickTarget.labelHint}`
                  : mapPickTarget.kind === 'unresolved'
                    ? `Đang chọn cho: ${mapPickTarget.labelHint}`
                    : mapPickTarget.kind === 'start'
                      ? 'Chọn điểm xuất phát mới'
                      : 'Thêm một điểm dừng mới'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelMapPick}
            className="min-h-11 shrink-0 rounded-lg border border-line-strong bg-surface-soft px-3 text-body font-semibold text-ink hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          >
            Hủy
          </button>
        </div>
      ) : null}
    </div>
  );
}
