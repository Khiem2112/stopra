import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DayAlternative, DayPlanRequest, DayPlanResponse } from '../types/tourism';
import { planDay } from '../services/tourismApi';
import { useDayPlanner } from './useDayPlanner';

vi.mock('../services/tourismApi', () => ({ planDay: vi.fn(), replanSavedTrip: vi.fn() }));

function option(id: string): DayAlternative {
  return {
    id, strategy: 'interests', visits: [], reasons: [], ends_at: '2026-11-27T10:00:00+07:00',
    elapsed_seconds: 100, waiting_seconds: 0, visit_seconds: 100, preference_matches: 0,
    estimated_schedule: false, cost: { known_minimum_vnd: 0, known_maximum_vnd: 0,
      missing_place_ids: [], complete: true, within_budget: true, people: 1, scope: 'test' },
    route: { ordered_stops: [], geometry: { type: 'LineString', coordinates: [[106.7, 10.77], [106.71, 10.78]] },
      legs: [], total_distance_meters: 0, total_duration_seconds: 0, routing_mode: 'osrm', warning: null },
  };
}
function response(...ids: string[]): DayPlanResponse {
  return { alternatives: ids.map(option), plan_id: 'plan', plan_token: 'token', messages: [], incomplete_search: false, routing_calls: 1 };
}
const request: DayPlanRequest = { start_place_id: 1, end_place_id: null,
  start_at: '2026-11-27T08:00:00+07:00', available_minutes: 480, people: 1,
  budget_vnd: 100, interests: [], required_place_ids: [], excluded_place_ids: [], max_visits: 2, travel_mode: 'driving' };
afterEach(() => cleanup());

describe('day planner response ordering', () => {
  it('keeps the selected previous itinerary when the next request fails', async () => {
    vi.mocked(planDay).mockResolvedValueOnce(response('a', 'b')).mockRejectedValueOnce(new Error('network failed'));
    const { result } = renderHook(useDayPlanner);
    await act(async () => { await result.current.plan(request); });
    act(() => result.current.select('b'));
    await act(async () => { await result.current.plan(request); });
    expect(result.current.selected?.id).toBe('b'); expect(result.current.error).toBe('network failed');
  });
  it('ignores an old response even if the server ignores cancellation', async () => {
    let first: ((value: DayPlanResponse) => void) | undefined;
    vi.mocked(planDay).mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }))
      .mockResolvedValueOnce(response('new'));
    const { result } = renderHook(useDayPlanner);
    act(() => { void result.current.plan(request); });
    await act(async () => { await result.current.plan({ ...request, budget_vnd: 200 }); });
    await act(async () => first?.(response('old')));
    expect(result.current.selected?.id).toBe('new');
  });
  it('does not override a new selection with a pending response', async () => {
    let late: ((value: DayPlanResponse) => void) | undefined;
    vi.mocked(planDay).mockResolvedValueOnce(response('a', 'b'))
      .mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    const { result } = renderHook(useDayPlanner);
    await act(async () => { await result.current.plan(request); });
    act(() => { void result.current.plan(request); });
    act(() => result.current.select('b'));
    await act(async () => late?.(response('late')));
    expect(result.current.selected?.id).toBe('b'); expect(result.current.pending).toBe(false);
  });
});
