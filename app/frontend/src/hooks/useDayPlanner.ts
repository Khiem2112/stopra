import { useCallback, useEffect, useRef, useState } from 'react';
import { planDay, replanSavedTrip } from '../services/tourismApi';
import type { DayAlternative, DayPlanRequest, DayPlanResponse, SavedTrip } from '../types/tourism';

export type UseDayPlannerResult = {
  result: DayPlanResponse | null; selected: DayAlternative | null;
  pending: boolean; error: string | null;
  plan: (request: DayPlanRequest) => Promise<boolean>;
  replan: (id: string, startAt: string) => Promise<boolean>;
  select: (id: string) => void;
  showSnapshot: (trip: SavedTrip) => void;
  cancelPending: () => void;
  reset: () => void;
};

export function useDayPlanner(): UseDayPlannerResult {
  const [result, setResult] = useState<DayPlanResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const cancelPending = useCallback((): void => {
    generation.current += 1; controller.current?.abort(); setPending(false);
  }, []);
  useEffect(() => () => { generation.current += 1; controller.current?.abort(); }, []);
  const run = useCallback(async (operation: (signal: AbortSignal) => Promise<DayPlanResponse>): Promise<boolean> => {
    controller.current?.abort();
    const current = ++generation.current;
    const next = new AbortController(); controller.current = next;
    setPending(true); setError(null);
    try {
      const response = await operation(next.signal);
      if (generation.current !== current) return false;
      setResult(response); setSelectedId(response.alternatives[0]?.id ?? null);
      return true;
    } catch (failure: unknown) {
      if (generation.current === current) setError(failure instanceof Error ? failure.message : 'Không thể lập lịch. Hãy thử lại.');
      return false;
    } finally {
      if (generation.current === current) setPending(false);
    }
  }, []);
  const plan = useCallback((request: DayPlanRequest): Promise<boolean> => run((signal) => planDay(request, signal)), [run]);
  const replan = useCallback((id: string, startAt: string): Promise<boolean> => run((signal) => replanSavedTrip(id, startAt, signal)), [run]);
  const select = useCallback((id: string): void => { cancelPending(); setSelectedId(id); }, [cancelPending]);
  const showSnapshot = useCallback((trip: SavedTrip): void => {
    cancelPending(); setError(null); setSelectedId(trip.snapshot.id);
    setResult({ plan_id: null, plan_token: null, alternatives: [trip.snapshot], messages: ['Đang xem kế hoạch đã lưu; chưa tính lại theo thông tin mới nhất.'], incomplete_search: false, routing_calls: 0 });
  }, [cancelPending]);
  const reset = useCallback((): void => {
    cancelPending(); setResult(null); setSelectedId(null); setError(null);
  }, [cancelPending]);
  return { result, selected: result?.alternatives.find((a) => a.id === selectedId) ?? null,
    pending, error, plan, replan, select, showSnapshot, cancelPending, reset };
}
