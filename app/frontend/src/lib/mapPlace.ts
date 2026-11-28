import { formatPlaceCategoryLabel } from './format';
import type {
  CoordinateInput,
  ExplicitStopInput,
  PlaceCandidate,
  SelectedPlace,
  StopMarkerItem,
} from '../types/trip';

export type MapRenderedFeatureLike = {
  id?: string | number;
  layer?: {
    id?: string;
    type?: string;
  };
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
  properties?: Record<string, unknown> | null;
};

const IGNORED_LAYER_IDS = new Set(['stopra-route-casing', 'stopra-route-line']);
const MACRO_CLASSES = new Set([
  'country',
  'continent',
  'ocean',
  'sea',
  'state',
  'province',
  'city',
  'region',
]);
const MACRO_LAYER_PATTERN = /(country|continent|ocean|water_name|state|boundary)/i;
const POI_LAYER_PATTERN = /(poi|landmark|attraction|park|transit|station|aerodrome|hospital|school)/i;
const SECONDARY_LAYER_PATTERN = /(building|housenumber|place|label)/i;

function readStringProperty(
  properties: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = properties[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
  }
  return null;
}

function extractAddress(properties: Record<string, unknown>): string | null {
  const directAddress = readStringProperty(properties, [
    'addr:full',
    'address',
    'formatted_address',
  ]);
  if (directAddress) {
    return directAddress;
  }

  const houseNumber = readStringProperty(properties, ['addr:housenumber', 'housenumber']);
  const street = readStringProperty(properties, ['addr:street', 'street']);
  const suburb = readStringProperty(properties, ['addr:suburb', 'suburb', 'ward']);
  const district = readStringProperty(properties, ['addr:district', 'district']);

  const parts: string[] = [];
  if (houseNumber && street) {
    parts.push(`${houseNumber} ${street}`);
  } else if (street) {
    parts.push(street);
  }
  if (suburb) {
    parts.push(suburb);
  }
  if (district) {
    parts.push(district);
  }

  return parts.length > 0 ? parts.join(', ') : null;
}

function extractFeaturePointCoords(
  feature: MapRenderedFeatureLike,
  fallbackLat: number,
  fallbackLng: number,
): { lat: number; lng: number } {
  const geometry = feature.geometry;
  if (geometry?.type === 'Point' && Array.isArray(geometry.coordinates) && geometry.coordinates.length >= 2) {
    const [rawLng, rawLat] = geometry.coordinates;
    if (
      typeof rawLat === 'number' &&
      typeof rawLng === 'number' &&
      Number.isFinite(rawLat) &&
      Number.isFinite(rawLng) &&
      Math.abs(rawLat) <= 90 &&
      Math.abs(rawLng) <= 180
    ) {
      return { lat: rawLat, lng: rawLng };
    }
  }
  return { lat: fallbackLat, lng: fallbackLng };
}

function scoreFeature(feature: MapRenderedFeatureLike): number {
  const layerId = feature.layer?.id ?? '';
  if (IGNORED_LAYER_IDS.has(layerId) || MACRO_LAYER_PATTERN.test(layerId)) {
    return -1;
  }

  const props = feature.properties;
  if (!props) {
    return -1;
  }

  const name = readStringProperty(props, ['name:vi', 'name', 'name:latin', 'name_en', 'name:en']);
  if (!name) {
    return -1;
  }

  const rawClass = readStringProperty(props, ['class'])?.toLowerCase();
  if (rawClass && MACRO_CLASSES.has(rawClass)) {
    return -1;
  }

  const hasPoiProperty =
    readStringProperty(props, ['subclass', 'amenity', 'tourism', 'shop', 'leisure', 'historic', 'healthcare']) !==
    null;

  if (POI_LAYER_PATTERN.test(layerId) || hasPoiProperty) {
    return 3;
  }
  if (SECONDARY_LAYER_PATTERN.test(layerId) || feature.layer?.type === 'symbol') {
    return 2;
  }
  return 1;
}

export function extractPlaceFromMapClick(
  lat: number,
  lng: number,
  features: readonly MapRenderedFeatureLike[],
): SelectedPlace {
  let bestFeature: MapRenderedFeatureLike | null = null;
  let bestScore = -1;

  for (const feature of features) {
    const score = scoreFeature(feature);
    if (score > bestScore) {
      bestScore = score;
      bestFeature = feature;
    }
  }

  if (bestFeature && bestFeature.properties) {
    const props = bestFeature.properties;
    const name = readStringProperty(props, ['name:vi', 'name', 'name:latin', 'name_en', 'name:en']);
    if (name) {
      const coords = extractFeaturePointCoords(bestFeature, lat, lng);
      const rawCategory = readStringProperty(props, [
        'subclass',
        'amenity',
        'tourism',
        'leisure',
        'shop',
        'category',
        'class',
      ]);
      const featureId =
        bestFeature.id !== undefined
          ? `feature-${String(bestFeature.id)}`
          : `feature-${coords.lat.toFixed(5)}-${coords.lng.toFixed(5)}`;
      return {
        id: featureId,
        name,
        address: extractAddress(props),
        category: formatPlaceCategoryLabel(rawCategory),
        lat: coords.lat,
        lng: coords.lng,
        origin: 'map_feature',
        isRecognized: true,
        source: 'map_feature',
      };
    }
  }

  return {
    id: `map-point-${lat.toFixed(5)}-${lng.toFixed(5)}`,
    name: 'Vị trí đã chọn trên bản đồ',
    address: null,
    category: null,
    lat,
    lng,
    origin: 'map_point',
    isRecognized: false,
    source: 'map_pin',
  };
}

export function createSelectedPlaceFromStopMarker(marker: StopMarkerItem): SelectedPlace {
  return {
    id: `stop-${marker.id}`,
    name: marker.label,
    address: marker.address ?? null,
    category: null,
    lat: marker.lat,
    lng: marker.lng,
    origin: 'route_stop',
    isRecognized: true,
    source: marker.source ?? null,
    stopId: marker.id,
    orderIndex: marker.orderIndex,
    isStart: marker.isStart,
    isEnd: marker.isEnd,
    confidence: marker.confidence ?? null,
  };
}

export function createSelectedPlaceFromCandidate(candidate: PlaceCandidate): SelectedPlace {
  return {
    id:
      candidate.id !== null
        ? `search-${candidate.id}`
        : `search-${candidate.lat.toFixed(5)}-${candidate.lng.toFixed(5)}`,
    name: candidate.name,
    address: candidate.address,
    category: formatPlaceCategoryLabel(candidate.category),
    lat: candidate.lat,
    lng: candidate.lng,
    origin: 'search_result',
    isRecognized: true,
    source: candidate.source,
    confidence: candidate.confidence,
  };
}

export function hasValidCoordinates(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

export function createExplicitStopFromSelectedPlace(
  place: SelectedPlace,
  role?: { isStart?: boolean; isEnd?: boolean },
): ExplicitStopInput {
  const stopId = (place.stopId ?? place.id).trim() || `place-${place.lat.toFixed(5)}-${place.lng.toFixed(5)}`;
  const trimmedName = place.name.trim();
  const label = trimmedName || `Điểm đến (${place.lat.toFixed(4)}, ${place.lng.toFixed(4)})`;
  const trimmedSource = place.source?.trim();
  const trimmedAddress = place.address?.trim();

  return {
    id: stopId,
    label,
    lat: place.lat,
    lng: place.lng,
    is_start: Boolean(role?.isStart),
    is_end: Boolean(role?.isEnd),
    ...(trimmedSource ? { source: trimmedSource } : {}),
    ...(trimmedAddress ? { address: trimmedAddress } : {}),
    ...(typeof place.confidence === 'number' && Number.isFinite(place.confidence)
      ? { confidence: Math.min(1, Math.max(0, place.confidence)) }
      : {}),
  };
}

export function buildDirectionsStops(
  origin: CoordinateInput,
  destination: SelectedPlace,
  originSource: 'gps' | 'map_pin',
): [ExplicitStopInput, ExplicitStopInput] {
  const originLabel =
    origin.label?.trim() ||
    (originSource === 'gps'
      ? 'Vị trí hiện tại (GPS)'
      : `Điểm xuất phát (${origin.lat.toFixed(4)}, ${origin.lng.toFixed(4)})`);

  const originStop: ExplicitStopInput = {
    id: originSource === 'gps' ? 'origin-gps' : 'origin-map-pin',
    label: originLabel,
    lat: origin.lat,
    lng: origin.lng,
    is_start: true,
    is_end: false,
    source: originSource,
    confidence: 1,
  };

  const destinationStop = createExplicitStopFromSelectedPlace(destination, {
    isStart: false,
    isEnd: true,
  });

  if (destinationStop.id === originStop.id) {
    destinationStop.id = `dest-${destinationStop.id}`;
  }

  return [originStop, destinationStop];
}
