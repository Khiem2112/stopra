import { useCallback, useEffect, useRef, useState } from 'react';
import { formatConfidencePercent, formatDistanceMeters, formatSourceLabel } from '../lib/format';
import { cn } from '../lib/cn';
import { ApiClientError, searchPlaces } from '../services/api';
import type { PlaceCandidate } from '../types/trip';

type ManualPlaceSearchProps = {
  initialQuery?: string;
  placeholder?: string;
  submitLabel?: string;
  onSelectCandidate: (candidate: PlaceCandidate) => void;
  onRequestMapPick?: () => void;
  className?: string;
};

export function ManualPlaceSearch({
  initialQuery = '',
  placeholder = 'Tìm địa chỉ, quán cà phê, địa danh TP.HCM...',
  submitLabel = 'Tìm',
  onSelectCandidate,
  onRequestMapPick,
  className,
}: ManualPlaceSearchProps) {
  const [query, setQuery] = useState(initialQuery);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [candidates, setCandidates] = useState<PlaceCandidate[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executeSearch = useCallback(async (rawTerm: string): Promise<void> => {
    const cleanTerm = rawTerm.trim();
    if (!cleanTerm) {
      setErrorMessage('Nhập tên đường, địa danh hoặc quận để tìm kiếm.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsSearching(true);
    setErrorMessage(null);
    setSubmittedQuery(cleanTerm);

    try {
      const result = await searchPlaces(cleanTerm, 5, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      setCandidates(result.candidates);
      setHasSearched(true);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Không thể tìm địa điểm lúc này. Vui lòng thử lại.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsSearching(false);
      }
    }
  }, []);

  const handleSearchSubmit = useCallback((): void => {
    void executeSearch(query);
  }, [executeSearch, query]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void executeSearch(query);
      }
    },
    [executeSearch, query],
  );

  return (
    <div className={cn('space-y-2', className)}>
      <div className="flex gap-2">
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Tìm địa điểm TP.HCM"
          className="min-h-11 flex-1 rounded-lg border border-line bg-surface-muted px-3 py-2 text-body text-ink placeholder:text-muted focus-visible:border-brand-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        />
        <button
          type="button"
          onClick={handleSearchSubmit}
          disabled={isSearching}
          className="min-h-11 shrink-0 rounded-lg bg-surface-soft px-3.5 text-body font-medium text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSearching ? 'Đang tìm...' : submitLabel}
        </button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-body text-danger"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={handleSearchSubmit}
            className="min-h-11 shrink-0 rounded border border-danger-border px-2.5 py-1 font-medium text-danger hover:bg-danger-soft-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            Thử lại
          </button>
        </div>
      ) : null}

      {hasSearched && !isSearching && !errorMessage && candidates.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface-muted p-3 text-body text-muted">
          <p className="font-medium text-ink">
            Không tìm thấy địa điểm nào cho &ldquo;{submittedQuery}&rdquo; tại TP.HCM.
          </p>
          <p className="mt-1 text-muted">
            Thử nhập tên ngắn gọn hơn (ví dụ tên đường hoặc địa danh nổi bật) hoặc chọn trực tiếp
            trên bản đồ.
          </p>
          {onRequestMapPick ? (
            <button
              type="button"
              onClick={onRequestMapPick}
              className="mt-2 min-h-11 rounded-lg border border-brand-border bg-brand-soft px-3 py-1.5 text-body font-medium text-brand hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              Chọn trực tiếp trên bản đồ
            </button>
          ) : null}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <ul className="space-y-1.5" aria-label="Kết quả tìm kiếm địa điểm">
          {candidates.map((candidate, index) => {
            const confidenceText = formatConfidencePercent(candidate.confidence);
            const candidateKey =
              candidate.id !== null
                ? `${candidate.id}-${candidate.lat}-${candidate.lng}`
                : `${candidate.name}-${candidate.lat}-${candidate.lng}-${index}`;
            return (
              <li key={candidateKey}>
                <button
                  type="button"
                  onClick={() => onSelectCandidate(candidate)}
                  className="flex min-h-11 w-full items-start justify-between gap-2 rounded-lg border border-line bg-surface-muted px-3 py-2 text-left transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body font-medium text-ink">
                      {candidate.name}
                    </div>
                    {candidate.address ? (
                      <div className="mt-0.5 truncate text-body text-muted">
                        {candidate.address}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-0.5 text-body text-muted">
                    <span className="rounded bg-surface-soft px-1.5 py-0.5 text-muted">
                      {formatSourceLabel(candidate.source)}
                    </span>
                    <span>
                      {confidenceText ? `Tin cậy ${confidenceText}` : null}
                      {candidate.distance_meters !== null
                        ? ` · ${formatDistanceMeters(candidate.distance_meters)}`
                        : null}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
