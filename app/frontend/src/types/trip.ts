export type LngLatTuple = [number, number];

export type RoutingMode = 'osrm' | 'fallback_haversine';

export type TripPlanStatus = 'planned' | 'needs_disambiguation';

export type AddStopPosition = 'before_end' | 'before_stop' | 'after_stop';

export type AddStopStatus = 'planned' | 'needs_disambiguation' | 'needs_placement_clarification';

export type PlacementClarificationReason =
  | 'reference_not_found'
  | 'reference_ambiguous'
  | 'reference_conflict_start'
  | 'reference_conflict_end';

export type UnresolvedReason =
  | 'not_found'
  | 'ambiguous'
  | 'missing_current_location'
  | 'missing_start_location'
  | 'category_not_found';

export type PlaceSource =
  | 'postgis_direct'
  | 'postgis_street_fallback'
  | 'postgis_category_nearby';

export type ComponentHealth = 'ok' | 'down';

export type HealthStatus = {
  status: 'ok' | 'degraded' | string;
  service: string;
  environment: string;
  components?: {
    postgres: ComponentHealth;
    redis: ComponentHealth;
    osrm: ComponentHealth;
  };
};

export type CoordinateInput = {
  lat: number;
  lng: number;
  label?: string;
};

export type GpsFix = CoordinateInput & {
  timestamp: number;
  accuracy: number;
};

export type PlaceCandidate = {
  id: number | null;
  name: string;
  category: string | null;
  address: string | null;
  lat: number;
  lng: number;
  confidence: number;
  tag_match?: boolean;
  distance_meters: number | null;
  source: PlaceSource;
};

export type GeocodeSearchResult = {
  query: string;
  normalized_query: string;
  candidates: PlaceCandidate[];
  resolved: boolean;
  best_match: PlaceCandidate | null;
  cache_hit: boolean;
  needs_disambiguation: boolean;
};

export type CategoryNearbyResult = {
  category: string;
  landmark_query: string;
  landmark: PlaceCandidate | null;
  candidates: PlaceCandidate[];
  resolved: boolean;
  best_match: PlaceCandidate | null;
  radius_meters: number;
  cache_hit: boolean;
};

export type ExplicitStopInput = {
  id?: string;
  label?: string;
  lat?: number;
  lng?: number;
  query?: string;
  category?: string;
  landmark_query?: string;
  radius_meters?: number;
  is_start?: boolean;
  is_end?: boolean;
  source?: string;
  address?: string;
  confidence?: number;
};

export type PromptTripPlanRequest = {
  prompt: string;
  current_location?: CoordinateInput;
  pin_end?: boolean;
  return_to_start?: boolean;
  preserve_order?: boolean;
};

export type ExplicitTripPlanRequest = {
  stops: ExplicitStopInput[];
  pin_end?: boolean;
  return_to_start?: boolean;
  preserve_order?: boolean;
};

export type OrderedStop = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  order_index: number;
  is_start: boolean;
  is_end: boolean;
  confidence: number | null;
  source: string | null;
  address: string | null;
};

export type ResolvedStopDraft = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  is_start: boolean;
  is_end: boolean;
  confidence: number | null;
  source: string | null;
  address: string | null;
};

export type UnresolvedStopInfo = {
  stop_id: string;
  original_query: string;
  reason: UnresolvedReason;
  message: string;
  is_start: boolean;
  is_end: boolean;
  candidates: PlaceCandidate[];
};

export type RouteLeg = {
  from_stop_id: string;
  to_stop_id: string;
  distance_meters: number;
  duration_seconds: number;
};

export type GeoJsonLineString = {
  type: 'LineString';
  coordinates: LngLatTuple[];
};

export type TripPlanResponse = {
  status: TripPlanStatus;
  trip_id: string | null;
  stops: OrderedStop[];
  resolved_stops: ResolvedStopDraft[];
  unresolved_stops: UnresolvedStopInfo[];
  total_distance_meters: number;
  total_duration_seconds: number;
  geometry: GeoJsonLineString | null;
  legs: RouteLeg[];
  routing_mode: RoutingMode | null;
  warning: string | null;
  cache_hit: boolean;
  duration_ms: number;
  stage_timings_ms: Record<string, number>;
  llm_provider: string | null;
  request_id: string;
  created_at: string | null;
};

export type ActiveRouteStopInput = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  is_start: boolean;
  is_end: boolean;
  confidence?: number | null;
  source?: string | null;
  address?: string | null;
};

export type InsertionPositionOption = {
  insert_index: number;
  label: string;
};

export type PlacementClarificationInfo = {
  reason: PlacementClarificationReason;
  reference_query: string | null;
  requested_position: AddStopPosition;
  message: string;
  matched_stop_ids: string[];
  options: InsertionPositionOption[];
};

export type AddStopToRouteRequest = {
  current_stops: ActiveRouteStopInput[];
  prompt?: string;
  new_stop?: ExplicitStopInput;
  insert_index?: number;
  current_location?: CoordinateInput;
};

export type AddStopToRouteResponse = {
  status: AddStopStatus;
  stops: OrderedStop[];
  total_distance_meters: number;
  total_duration_seconds: number;
  geometry: GeoJsonLineString | null;
  legs: RouteLeg[];
  routing_mode: RoutingMode | null;
  warning: string | null;
  cache_hit: boolean;
  duration_ms: number;
  stage_timings_ms: Record<string, number>;
  llm_provider: string | null;
  request_id: string;
  inserted_index: number | null;
  added_stop_id: string | null;
  resolved_new_stop: ResolvedStopDraft | null;
  unresolved_stop: UnresolvedStopInfo | null;
  placement_clarification: PlacementClarificationInfo | null;
};

export type ApiErrorPayload = {
  code?: string;
  message?: string;
  request_id?: string;
  detail?: unknown;
};

export type SamplePromptItem = {
  id: string;
  title: string;
  prompt: string;
};

export type RouteHistoryItem = {
  id: string;
  title: string;
  prompt: string | null;
  savedAt: string;
  trip: TripPlanResponse;
};

export type MapPickTarget =
  | { kind: 'manual' }
  | { kind: 'start' }
  | { kind: 'unresolved'; stopId: string; labelHint: string }
  | { kind: 'directions_origin'; destination: SelectedPlace }
  | { kind: 'add_stop_pin'; labelHint: string; insertIndex: number | null };

export type StopMarkerItem = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  orderIndex: number | null;
  isStart: boolean;
  isEnd: boolean;
  isResolvedDraft?: boolean;
  address?: string | null;
  source?: string | null;
  confidence?: number | null;
};

export type SelectedPlaceOrigin = 'route_stop' | 'map_feature' | 'map_point' | 'search_result';

export type SelectedPlace = {
  id: string;
  name: string;
  address: string | null;
  category: string | null;
  lat: number;
  lng: number;
  origin: SelectedPlaceOrigin;
  isRecognized: boolean;
  source: string | null;
  stopId?: string | null;
  orderIndex?: number | null;
  isStart?: boolean;
  isEnd?: boolean;
  confidence?: number | null;
};
