import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { JSX } from 'react';
import { cn } from '../lib/cn';
import { SAMPLE_PROMPTS } from '../lib/format';
import type { UseGeolocationResult } from '../hooks/useGeolocation';
import type { LoadingStage, TripUiStatus } from '../hooks/usePlanTrip';
import type { SpeechStatus } from '../hooks/useSpeechPrompt';
import type { UnifiedSearchPanelState } from '../hooks/useUnifiedSearch';
import type { HealthStatus, PlaceCandidate } from '../types/trip';
import { GpsTrackingControls } from './GpsTrackingControls';
import { CloseIcon, MenuIcon, MicIcon, SendIcon, StopIcon } from './Icons';
import { UnifiedSearchPanel } from './UnifiedSearchPanel';

type PromptBarProps = {
  promptText: string;
  onPromptChange: (value: string) => void;
  onSubmitPrompt: (overridePrompt?: string) => void;
  uiStatus: TripUiStatus;
  loadingStage: LoadingStage;
  gps: UseGeolocationResult;
  onToggleGps: () => void;
  onRecenterGps: () => void;
  isSpeechSupported: boolean;
  speechStatus: SpeechStatus;
  speechError: string | null;
  useBrowserFallback: boolean;
  onToggleSpeech: () => void;
  isManualPanelOpen: boolean;
  onToggleManualPanel: () => void;
  healthStatus: HealthStatus | null;
  searchPanel?: UnifiedSearchPanelState;
  isPlaceSearching?: boolean;
  isAddingStop?: boolean;
  onSelectSearchCandidate?: (candidate: PlaceCandidate) => void;
  onChoosePlaceSearch?: () => void;
  onChooseRoutePlan?: () => void;
  onChoosePlaceFromNoRoute?: () => void;
  onOpenManualFromSearch?: () => void;
  onRetryPlaceSearch?: () => void;
  onPickPlaceOnMap?: () => void;
  onDismissSearchPanel?: () => void;
};

const FOCUSABLE_MENU_SELECTOR = 'button:not(:disabled), a[href]';

export function PromptBar({
  promptText,
  onPromptChange,
  onSubmitPrompt,
  uiStatus,
  loadingStage,
  gps,
  onToggleGps,
  onRecenterGps,
  isSpeechSupported,
  speechStatus,
  speechError,
  useBrowserFallback,
  onToggleSpeech,
  isManualPanelOpen,
  onToggleManualPanel,
  healthStatus,
  searchPanel,
  isPlaceSearching = false,
  isAddingStop = false,
  onSelectSearchCandidate,
  onChoosePlaceSearch,
  onChooseRoutePlan,
  onChoosePlaceFromNoRoute,
  onOpenManualFromSearch,
  onRetryPlaceSearch,
  onPickPlaceOnMap,
  onDismissSearchPanel,
}: PromptBarProps): JSX.Element {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isLoading = uiStatus === 'loading' || isPlaceSearching;
  const isPromptBusy = isLoading || isAddingStop;
  const hasPromptContent = promptText.trim().length > 0;
  const isRecording = speechStatus === 'recording';
  const isRequestingMic = speechStatus === 'requesting';
  const isSpeechActive = isRecording || isRequestingMic;

  const speechAriaLabel = {
    idle: useBrowserFallback ? 'Dùng nhận dạng trình duyệt' : 'Giọng nói',
    requesting: 'Hủy mở micro',
    recording: 'Dừng nghe',
    transcribing: 'Nói lại',
  }[speechStatus];

  const speechStatusText =
    speechStatus === 'requesting'
      ? 'Đang mở micro...'
      : speechStatus === 'recording'
        ? 'Đang nghe... Nhấn nút micro để dừng ghi âm.'
        : speechStatus === 'transcribing'
          ? 'Đang nhận dạng giọng nói...'
          : null;

  const closeMenu = useCallback((restoreFocus: boolean): void => {
    setIsMenuOpen(false);
    if (restoreFocus) {
      menuButtonRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }

    const firstFocusable = menuRef.current?.querySelector<HTMLElement>(FOCUSABLE_MENU_SELECTOR);
    firstFocusable?.focus();

    const handleOutsideEvent = (event: MouseEvent | TouchEvent): void => {
      const target = event.target;
      if (target instanceof Node && !wrapperRef.current?.contains(target)) {
        setIsMenuOpen(false);
      }
    };

    const handleDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(true);
      }
    };

    document.addEventListener('mousedown', handleOutsideEvent);
    document.addEventListener('touchstart', handleOutsideEvent);
    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideEvent);
      document.removeEventListener('touchstart', handleOutsideEvent);
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [closeMenu, isMenuOpen]);

  const handleMenuKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return;
      }
      const focusable = Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_MENU_SELECTOR) ?? [],
      );
      if (focusable.length === 0) {
        return;
      }
      event.preventDefault();
      const currentIndex = focusable.findIndex((item) => item === document.activeElement);
      const nextIndex =
        event.key === 'ArrowDown'
          ? (currentIndex + 1) % focusable.length
          : (currentIndex - 1 + focusable.length) % focusable.length;
      focusable[nextIndex]?.focus();
    },
    [],
  );

  const handleFormSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      if (!promptText.trim() || isLoading) {
        return;
      }
      onSubmitPrompt();
    },
    [isLoading, onSubmitPrompt, promptText],
  );

  const handleToggleMenu = useCallback((): void => {
    setIsMenuOpen((prev) => {
      const next = !prev;
      if (next) {
        onDismissSearchPanel?.();
      }
      return next;
    });
  }, [onDismissSearchPanel]);

  const handleEditQueryFromPanel = useCallback((): void => {
    onDismissSearchPanel?.();
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [onDismissSearchPanel]);

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Escape' && searchPanel && searchPanel.kind !== 'idle') {
        event.preventDefault();
        onDismissSearchPanel?.();
      }
    },
    [onDismissSearchPanel, searchPanel],
  );

  const handleOpenManualFromMenu = useCallback((): void => {
    setIsMenuOpen(false);
    onToggleManualPanel();
  }, [onToggleManualPanel]);

  const handleRecenterFromMenu = useCallback((): void => {
    onRecenterGps();
    setIsMenuOpen(false);
  }, [onRecenterGps]);

  const handleSelectSamplePrompt = useCallback(
    (samplePrompt: string): void => {
      setIsMenuOpen(false);
      onSubmitPrompt(samplePrompt);
    },
    [onSubmitPrompt],
  );

  const osrmDown = healthStatus?.components?.osrm === 'down';
  const showVoiceFeedback = Boolean(speechStatusText || speechError);
  const showGpsErrorInline = Boolean(gps.error && !isMenuOpen);
  const showLoadingHint = uiStatus === 'loading' && loadingStage !== 'silent';
  const showSearchPanel =
    !isMenuOpen && searchPanel !== undefined && searchPanel.kind !== 'idle';

  return (
    <div ref={wrapperRef} className="pointer-events-auto relative">
      {showSearchPanel &&
      onSelectSearchCandidate &&
      onChoosePlaceSearch &&
      onChooseRoutePlan &&
      onRetryPlaceSearch &&
      onPickPlaceOnMap &&
      onDismissSearchPanel ? (
        <UnifiedSearchPanel
          panel={searchPanel}
          onSelectCandidate={onSelectSearchCandidate}
          onChoosePlaceSearch={onChoosePlaceSearch}
          onChooseRoutePlan={onChooseRoutePlan}
          onChoosePlaceFromNoRoute={onChoosePlaceFromNoRoute}
          onOpenManualPanel={onOpenManualFromSearch}
          onRetrySearch={onRetryPlaceSearch}
          onEditQuery={handleEditQueryFromPanel}
          onPickOnMap={onPickPlaceOnMap}
          onDismiss={onDismissSearchPanel}
        />
      ) : null}

      {isMenuOpen ? (
        <div
          id={menuId}
          ref={menuRef}
          role="dialog"
          aria-label="Menu tùy chọn"
          onKeyDown={handleMenuKeyDown}
          className="mb-2 max-h-[68dvh] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-3 shadow-xl backdrop-blur"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-line pb-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 items-center rounded-md bg-brand-soft px-2 text-body font-bold tracking-wide text-brand">
                STOPRA
              </span>
              <span className="text-body font-medium text-muted">Tùy chọn</span>
              {osrmDown ? (
                <span className="rounded-md border border-warning-border bg-warning-soft px-2 py-0.5 text-body font-medium text-warning">
                  OSRM tạm gián đoạn
                </span>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => closeMenu(true)}
              aria-label="Đóng tùy chọn"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted text-ink transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
            >
              <CloseIcon />
            </button>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={handleOpenManualFromMenu}
                aria-pressed={isManualPanelOpen}
                className={cn(
                  'min-h-11 w-full rounded-xl border px-3 text-left text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
                  isManualPanelOpen
                    ? 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover'
                    : 'border-line bg-surface-muted text-ink hover:bg-surface-hover',
                )}
              >
                {isManualPanelOpen ? 'Đóng tìm điểm thủ công' : 'Tìm điểm thủ công'}
              </button>

              <a
                href="/day"
                className="flex min-h-11 w-full items-center rounded-xl border border-line bg-surface-muted px-3 text-body font-semibold text-brand transition hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
              >
                Du lịch một ngày và lịch sử
              </a>
            </div>

            <GpsTrackingControls
              gps={gps}
              onRecenter={handleRecenterFromMenu}
              onToggleOneShotGps={onToggleGps}
              compact
            />

            <section aria-label="Gợi ý chuyến đi" className="border-t border-line pt-2.5">
              <h2 className="mb-1.5 text-body font-semibold text-muted">Gợi ý chuyến đi</h2>
              <div className="flex flex-col gap-1.5">
                {SAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() => handleSelectSamplePrompt(sample.prompt)}
                    disabled={isPromptBusy}
                    className="min-h-11 w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-left text-body text-ink transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {sample.title}
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      <section
        aria-label="Thanh nhập hành trình"
        className="rounded-2xl border border-line bg-surface p-2 shadow-lg backdrop-blur"
      >
        {showVoiceFeedback || showGpsErrorInline || showLoadingHint ? (
          <div className="mb-1.5 space-y-1 px-1.5" role="status" aria-live="polite">
            {speechStatusText ? (
              <p className={cn('text-body font-medium', isRecording ? 'text-danger' : 'text-brand')}>
                {speechStatusText}
              </p>
            ) : null}
            {speechError ? <p className="text-body text-warning">{speechError}</p> : null}
            {showGpsErrorInline ? <p className="text-body text-warning">{gps.error}</p> : null}
            {showLoadingHint ? (
              <p className="text-body text-muted">
                {loadingStage === 'parsing'
                  ? 'Đang phân tích điểm dừng...'
                  : 'Đang tối ưu lộ trình...'}
              </p>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={handleFormSubmit} className="flex items-center gap-1.5">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={handleToggleMenu}
            aria-label="Tùy chọn"
            aria-expanded={isMenuOpen}
            aria-haspopup="dialog"
            aria-controls={menuId}
            className={cn(
              'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
              isMenuOpen
                ? 'border-brand-border bg-brand-soft text-brand'
                : 'border-line bg-surface-muted text-ink hover:bg-surface-hover',
            )}
          >
            <MenuIcon />
          </button>

          <input
            ref={inputRef}
            type="text"
            value={promptText}
            onChange={(event) => onPromptChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Bạn muốn đi đâu?"
            aria-label="Bạn muốn đi đâu?"
            enterKeyHint="send"
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface-muted px-3 py-2 text-body text-ink placeholder:text-muted focus-visible:border-brand-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
          />

          {isSpeechSupported ? (
            <button
              type="button"
              onClick={onToggleSpeech}
              aria-label={speechAriaLabel}
              aria-pressed={isSpeechActive}
              className={cn(
                'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
                isRecording
                  ? 'border-danger-border bg-danger-soft text-danger hover:bg-danger-soft-hover'
                  : isRequestingMic
                    ? 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover'
                    : 'border-line bg-surface-muted text-ink hover:bg-surface-hover',
              )}
            >
              {isRecording ? <StopIcon /> : <MicIcon />}
            </button>
          ) : null}

          {hasPromptContent ? (
            <button
              type="submit"
              disabled={isLoading}
              aria-label="Tìm lộ trình"
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              <SendIcon />
            </button>
          ) : null}
        </form>
      </section>
    </div>
  );
}
