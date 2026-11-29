import { useCallback, useState } from 'react';
import {
  createRouteHistoryItem,
  readRouteHistory,
  upsertRouteHistoryItem,
  writeRouteHistory,
} from '../lib/routeHistory';
import type { RouteHistoryItem, TripPlanResponse } from '../types/trip';

export type UseRouteHistoryResult = {
  items: RouteHistoryItem[];
  recordRoute: (trip: TripPlanResponse, prompt?: string | null) => void;
  removeRoute: (id: string) => void;
  clearHistory: () => void;
};

export function useRouteHistory(): UseRouteHistoryResult {
  const [items, setItems] = useState<RouteHistoryItem[]>(() => readRouteHistory());

  const recordRoute = useCallback((trip: TripPlanResponse, prompt: string | null = null): void => {
    if (trip.status !== 'planned' || trip.stops.length < 2) {
      return;
    }
    setItems((previous) => {
      const nextItem = createRouteHistoryItem(trip, prompt);
      const updated = upsertRouteHistoryItem(previous, nextItem);
      writeRouteHistory(updated);
      return updated;
    });
  }, []);

  const removeRoute = useCallback((id: string): void => {
    setItems((previous) => {
      const updated = previous.filter((item) => item.id !== id);
      writeRouteHistory(updated);
      return updated;
    });
  }, []);

  const clearHistory = useCallback((): void => {
    setItems([]);
    writeRouteHistory([]);
  }, []);

  return {
    items,
    recordRoute,
    removeRoute,
    clearHistory,
  };
}
