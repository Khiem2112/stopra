import { useCallback, useEffect, useRef, useState } from 'react';
import { createSelectedPlaceFromCandidate } from '../lib/mapPlace';
import {
  cleanQueryText,
  classifySearchIntent,
  extractCategoryNearLandmark,
  isConfidentSinglePlaceMatch,
} from '../lib/searchIntent';
import type { AmbiguousIntentReason } from '../lib/searchIntent';
import { ApiClientError, searchPlaces, searchPlacesNearLandmark } from '../services/api';
import type { PlaceCandidate, SelectedPlace } from '../types/trip';

export type UnifiedSearchPanelState =
  | { kind: 'idle' }
  | { kind: 'loading'; query: string; mode: 'direct' | 'nearby' }
  | {
      kind: 'suggestions';
      query: string;
      mode: 'direct' | 'nearby';
      candidates: PlaceCandidate[];
      landmarkName: string | null;
      isLiveAutocomplete: boolean;
    }
  | {
      kind: 'empty';
      query: string;
      mode: 'direct' | 'nearby';
      landmarkMissing?: boolean;
    }
  | {
      kind: 'error';
      query: string;
      message: string;
      code: string | null;
    }
  | {
      kind: 'ambiguous_intent';
      rawInput: string;
      placeQuery: string;
      reason: AmbiguousIntentReason;
    };

type RetryableSearchAction =
  | { kind: 'direct'; query: string }
  | { kind: 'nearby'; category: string; landmark: string; displayQuery: string };

export type UseUnifiedSearchOptions = {
  hasActiveRoute: boolean;
  onSelectPlace: (place: SelectedPlace) => void;
  onPlanRoute: (prompt: string) => void | Promise<void>;
  debounceMs?: number;
};

export type UseUnifiedSearchResult = {
  panel: UnifiedSearchPanelState;
  isSearching: boolean;
  handleInputChange: (value: string) => void;
  submitQuery: (rawInput: string) => Promise<void>;
  selectCandidate: (candidate: PlaceCandidate) => void;
  choosePlaceSearchFromAmbiguous: () => Promise<void>;
  chooseRoutePlanFromAmbiguous: () => void;
  retrySearch: () => Promise<void>;
  dismissPanel: () => void;
  cancelSearch: () => void;
};

const DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS = 250;
const MIN_AUTOCOMPLETE_LENGTH = 2;
const DEFAULT_SEARCH_LIMIT = 5;
const DEFAULT_NEARBY_RADIUS_METERS = 1000;

function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof DOMException && cause.name === 'AbortError') ||
    (cause instanceof Error && cause.name === 'AbortError')
  );
}

export function useUnifiedSearch({
  hasActiveRoute,
  onSelectPlace,
  onPlanRoute,
  debounceMs = DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS,
}: UseUnifiedSearchOptions): UseUnifiedSearchResult {
  const [panel, setPanel] = useState<UnifiedSearchPanelState>({ kind: 'idle' });

  const abortControllerRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);
  const lastRetryActionRef = useRef<RetryableSearchAction | null>(null);

  const hasActiveRouteRef = useRef(hasActiveRoute);
  hasActiveRouteRef.current = hasActiveRoute;

  const onSelectPlaceRef = useRef(onSelectPlace);
  onSelectPlaceRef.current = onSelectPlace;

  const onPlanRouteRef = useRef(onPlanRoute);
  onPlanRouteRef.current = onPlanRoute;

  const clearPendingWork = useCallback((): number => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestSeqRef.current += 1;
    return requestSeqRef.current;
  }, []);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const cancelSearch = useCallback((): void => {
    clearPendingWork();
    setPanel((current) =>
      current.kind === 'loading' ||
      (current.kind === 'suggestions' && current.isLiveAutocomplete)
        ? { kind: 'idle' }
        : current,
    );
  }, [clearPendingWork]);

  const dismissPanel = useCallback((): void => {
    clearPendingWork();
    setPanel({ kind: 'idle' });
  }, [clearPendingWork]);

  const executeDirectSearch = useCallback(
    async (query: string, isLiveAutocomplete: boolean): Promise<void> => {
      const cleanTerm = cleanQueryText(query);
      if (!cleanTerm) {
        setPanel({ kind: 'idle' });
        return;
      }

      const seq = clearPendingWork();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (!isLiveAutocomplete) {
        lastRetryActionRef.current = { kind: 'direct', query: cleanTerm };
        setPanel({ kind: 'loading', query: cleanTerm, mode: 'direct' });
      }

      try {
        const result = await searchPlaces(cleanTerm, DEFAULT_SEARCH_LIMIT, controller.signal);
        if (controller.signal.aborted || requestSeqRef.current !== seq) {
          return;
        }

        if (isLiveAutocomplete) {
          if (result.candidates.length > 0) {
            setPanel({
              kind: 'suggestions',
              query: cleanTerm,
              mode: 'direct',
              candidates: result.candidates,
              landmarkName: null,
              isLiveAutocomplete: true,
            });
          } else {
            setPanel({ kind: 'idle' });
          }
          return;
        }

        if (result.candidates.length === 0) {
          setPanel({ kind: 'empty', query: cleanTerm, mode: 'direct' });
          return;
        }

        if (isConfidentSinglePlaceMatch(result) && result.best_match) {
          setPanel({ kind: 'idle' });
          onSelectPlaceRef.current(createSelectedPlaceFromCandidate(result.best_match));
          return;
        }

        setPanel({
          kind: 'suggestions',
          query: cleanTerm,
          mode: 'direct',
          candidates: result.candidates,
          landmarkName: null,
          isLiveAutocomplete: false,
        });
      } catch (cause: unknown) {
        if (isAbortError(cause) || controller.signal.aborted || requestSeqRef.current !== seq) {
          return;
        }
        if (isLiveAutocomplete) {
          // Keep typing uninterrupted if background autocomplete fails; explicit submit surfaces retry UI.
          return;
        }
        if (cause instanceof ApiClientError) {
          setPanel({
            kind: 'error',
            query: cleanTerm,
            message: cause.message,
            code: cause.code,
          });
        } else {
          setPanel({
            kind: 'error',
            query: cleanTerm,
            message: 'Không thể tìm địa điểm lúc này. Vui lòng thử lại.',
            code: null,
          });
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [clearPendingWork],
  );

  const executeNearbySearch = useCallback(
    async (
      category: string,
      landmark: string,
      displayQuery: string,
      isLiveAutocomplete: boolean,
    ): Promise<void> => {
      const seq = clearPendingWork();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (!isLiveAutocomplete) {
        lastRetryActionRef.current = {
          kind: 'nearby',
          category,
          landmark,
          displayQuery,
        };
        setPanel({ kind: 'loading', query: displayQuery, mode: 'nearby' });
      }

      try {
        const result = await searchPlacesNearLandmark(
          category,
          landmark,
          DEFAULT_NEARBY_RADIUS_METERS,
          DEFAULT_SEARCH_LIMIT,
          controller.signal,
        );
        if (controller.signal.aborted || requestSeqRef.current !== seq) {
          return;
        }

        if (result.candidates.length === 0) {
          if (isLiveAutocomplete) {
            setPanel({ kind: 'idle' });
          } else {
            setPanel({
              kind: 'empty',
              query: displayQuery,
              mode: 'nearby',
              landmarkMissing: result.landmark === null,
            });
          }
          return;
        }

        setPanel({
          kind: 'suggestions',
          query: displayQuery,
          mode: 'nearby',
          candidates: result.candidates,
          landmarkName: result.landmark?.name ?? landmark,
          isLiveAutocomplete,
        });
      } catch (cause: unknown) {
        if (isAbortError(cause) || controller.signal.aborted || requestSeqRef.current !== seq) {
          return;
        }
        if (isLiveAutocomplete) {
          return;
        }
        if (cause instanceof ApiClientError) {
          setPanel({
            kind: 'error',
            query: displayQuery,
            message: cause.message,
            code: cause.code,
          });
        } else {
          setPanel({
            kind: 'error',
            query: displayQuery,
            message: 'Không thể tìm địa điểm gần địa danh lúc này. Vui lòng thử lại.',
            code: null,
          });
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [clearPendingWork],
  );

  const handleInputChange = useCallback(
    (value: string): void => {
      clearPendingWork();
      const trimmed = value.trim();
      if (trimmed.length < MIN_AUTOCOMPLETE_LENGTH) {
        setPanel({ kind: 'idle' });
        return;
      }

      const intent = classifySearchIntent(trimmed, {
        hasActiveRoute: hasActiveRouteRef.current,
      });

      if (intent.kind === 'route_plan' || intent.kind === 'ambiguous') {
        setPanel({ kind: 'idle' });
        return;
      }

      // Clear stale error/empty/ambiguous cards once the user resumes editing.
      setPanel((current) =>
        current.kind === 'suggestions' && current.isLiveAutocomplete ? current : { kind: 'idle' },
      );

      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (intent.kind === 'category_near_landmark') {
          void executeNearbySearch(
            intent.category,
            intent.landmark,
            cleanQueryText(trimmed),
            true,
          );
          return;
        }
        if (intent.query.length >= MIN_AUTOCOMPLETE_LENGTH) {
          void executeDirectSearch(intent.query, true);
        }
      }, debounceMs);
    },
    [clearPendingWork, debounceMs, executeDirectSearch, executeNearbySearch],
  );

  const submitQuery = useCallback(
    async (rawInput: string): Promise<void> => {
      clearPendingWork();
      const trimmed = rawInput.trim();
      if (!trimmed) {
        setPanel({ kind: 'idle' });
        return;
      }

      const intent = classifySearchIntent(trimmed, {
        hasActiveRoute: hasActiveRouteRef.current,
      });

      if (intent.kind === 'route_plan') {
        setPanel({ kind: 'idle' });
        await onPlanRouteRef.current(intent.prompt);
        return;
      }

      if (intent.kind === 'ambiguous') {
        setPanel({
          kind: 'ambiguous_intent',
          rawInput: trimmed,
          placeQuery: intent.cleanedQuery,
          reason: intent.reason,
        });
        return;
      }

      if (intent.kind === 'category_near_landmark') {
        await executeNearbySearch(
          intent.category,
          intent.landmark,
          cleanQueryText(trimmed),
          false,
        );
        return;
      }

      await executeDirectSearch(intent.query, false);
    },
    [clearPendingWork, executeDirectSearch, executeNearbySearch],
  );

  const selectCandidate = useCallback(
    (candidate: PlaceCandidate): void => {
      clearPendingWork();
      setPanel({ kind: 'idle' });
      onSelectPlaceRef.current(createSelectedPlaceFromCandidate(candidate));
    },
    [clearPendingWork],
  );

  const choosePlaceSearchFromAmbiguous = useCallback(async (): Promise<void> => {
    if (panel.kind !== 'ambiguous_intent') {
      return;
    }
    const targetQuery = panel.placeQuery || panel.rawInput;
    const nearby = extractCategoryNearLandmark(targetQuery);
    if (nearby) {
      await executeNearbySearch(nearby.category, nearby.landmark, cleanQueryText(targetQuery), false);
      return;
    }
    await executeDirectSearch(targetQuery, false);
  }, [executeDirectSearch, executeNearbySearch, panel]);

  const chooseRoutePlanFromAmbiguous = useCallback((): void => {
    if (panel.kind !== 'ambiguous_intent') {
      return;
    }
    const rawPrompt = panel.rawInput;
    clearPendingWork();
    setPanel({ kind: 'idle' });
    void onPlanRouteRef.current(rawPrompt);
  }, [clearPendingWork, panel]);

  const retrySearch = useCallback(async (): Promise<void> => {
    const action = lastRetryActionRef.current;
    if (!action) {
      return;
    }
    if (action.kind === 'nearby') {
      await executeNearbySearch(action.category, action.landmark, action.displayQuery, false);
      return;
    }
    await executeDirectSearch(action.query, false);
  }, [executeDirectSearch, executeNearbySearch]);

  return {
    panel,
    isSearching: panel.kind === 'loading',
    handleInputChange,
    submitQuery,
    selectCandidate,
    choosePlaceSearchFromAmbiguous,
    chooseRoutePlanFromAmbiguous,
    retrySearch,
    dismissPanel,
    cancelSearch,
  };
}
