import type { GeoJsonLineString, OrderedStop, RouteLeg, RoutingMode } from './trip';

export type PriceReference = {
  minimum: number; maximum: number; unit: 'person' | 'group'; currency: 'VND';
  source_url: string; verified_on: string;
};
export type TourismPlace = {
  id: number; name: string; lat: number; lng: number; address: string | null; data_source: string;
  provenance: Record<string, string | null>[];
  metadata: {
    activity: 'sightseeing' | 'food' | 'leisure'; interests: string[]; visit_minutes: number;
    in_hcmc: boolean; source_url: string; verified_on: string;
    opening_hours: { weekday: number; opens: number; closes: number }[];
    price: PriceReference | null;
  };
};
export type DayPlanRequest = {
  start_place_id: number; end_place_id: number | null; start_at: string;
  available_minutes: number; people: number; budget_vnd: number; interests: string[];
  required_place_ids: number[]; excluded_place_ids: number[]; max_visits: number; travel_mode: 'driving';
};
export type ScheduledVisit = {
  place: TourismPlace; arrival_at: string; starts_at: string; ends_at: string; waiting_seconds: number;
  price: PriceReference | null; group_minimum_vnd: number | null; group_maximum_vnd: number | null;
};
export type CostEstimate = {
  known_minimum_vnd: number; known_maximum_vnd: number; missing_place_ids: number[];
  complete: boolean; within_budget: boolean | null; people: number; scope: string;
};
export type DayAlternative = {
  id: string; strategy: 'interests' | 'saving' | 'less_travel'; reasons: string[];
  visits: ScheduledVisit[]; cost: CostEstimate; ends_at: string; elapsed_seconds: number;
  waiting_seconds: number; visit_seconds: number; preference_matches: number; estimated_schedule: boolean;
  route: {
    ordered_stops: OrderedStop[]; geometry: GeoJsonLineString; legs: RouteLeg[];
    total_distance_meters: number; total_duration_seconds: number; routing_mode: RoutingMode;
    warning: string | null;
  };
};
export type DayPlanResponse = {
  plan_id: string | null; plan_token: string | null; alternatives: DayAlternative[];
  messages: string[]; incomplete_search: boolean; routing_calls: number;
};
export type SavedTrip = {
  id: string; name: string; request_payload: DayPlanRequest; snapshot: DayAlternative;
  created_at: string; updated_at: string; archived: boolean;
};
export type HistoryItem = Pick<SavedTrip, 'id' | 'name' | 'created_at' | 'updated_at' | 'archived'>;
export type HistoryPage = { items: HistoryItem[]; next_cursor: string | null };
export type Account = { email: string; expires_at: string };
export type ShareStatus = { id: string; expires_at: string; revoked_at: string | null; created_at: string };
export type PublicSnapshot = {
  schema_version: 1; visits: {
    place: Omit<TourismPlace, 'metadata'>; starts_at: string; ends_at: string;
    price: PriceReference | null; group_minimum_vnd: number | null; group_maximum_vnd: number | null;
  }[];
  cost: CostEstimate; estimated_schedule: boolean; travel_mode: 'driving'; notice: string;
};
