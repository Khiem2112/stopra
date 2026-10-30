import { useCallback } from 'react';
import { cn } from '../lib/cn';
import { SAMPLE_PROMPTS } from '../lib/format';
import type { GeolocationStatus } from '../hooks/useGeolocation';
import type { LoadingStage, TripUiStatus } from '../hooks/usePlanTrip';
import type { SpeechStatus } from '../hooks/useSpeechPrompt';
import type { CoordinateInput, HealthStatus } from '../types/trip';

type PromptBarProps = {
  promptText: string;
  onPromptChange: (value: string) => void;
  onSubmitPrompt: (overridePrompt?: string) => void;
  uiStatus: TripUiStatus;
  loadingStage: LoadingStage;
  gpsPosition: CoordinateInput | null;
  gpsStatus: GeolocationStatus;
  gpsError: string | null;
  onToggleGps: () => void;
  isSpeechSupported: boolean;
  speechStatus: SpeechStatus;
  speechError: string | null;
  useBrowserFallback: boolean;
  onToggleSpeech: () => void;
  isManualPanelOpen: boolean;
  onToggleManualPanel: () => void;
  healthStatus: HealthStatus | null;
  showSamplePrompts: boolean;
};

export function PromptBar({
  promptText,
  onPromptChange,
  onSubmitPrompt,
  uiStatus,
  loadingStage,
  gpsPosition,
  gpsStatus,
  gpsError,
  onToggleGps,
  isSpeechSupported,
  speechStatus,
  speechError,
  useBrowserFallback,
  onToggleSpeech,
  isManualPanelOpen,
  onToggleManualPanel,
  healthStatus,
  showSamplePrompts,
}: PromptBarProps) {
  const isLoading = uiStatus === 'loading';
  const showButtonSpinner = isLoading && loadingStage !== 'silent';
  const isListening = speechStatus === 'recording';
  const speechLabel = {
    idle: useBrowserFallback ? 'Dùng nhận dạng trình duyệt' : 'Giọng nói',
    requesting: 'Hủy mở micro',
    recording: 'Dừng nghe',
    transcribing: 'Nói lại',
  }[speechStatus];

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        onSubmitPrompt();
      }
    },
    [onSubmitPrompt],
  );

  const handleFormSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      onSubmitPrompt();
    },
    [onSubmitPrompt],
  );

  const osrmDown = healthStatus?.components?.osrm === 'down';

  return (
    <section
      aria-label="Thanh nhập hành trình"
      className="rounded-2xl border border-line bg-surface p-3 shadow-lg backdrop-blur"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 items-center rounded-md bg-brand-soft px-2 text-body font-bold tracking-wide text-brand">
            STOPRA
          </span>
          <span className="text-body font-medium text-muted">TP. Hồ Chí Minh</span>
        </div>

        <div className="flex items-center gap-1.5">
          {osrmDown ? (
            <span className="rounded-md border border-warning-border bg-warning-soft px-2 py-0.5 text-body font-medium text-warning">
              OSRM tạm gián đoạn
            </span>
          ) : healthStatus ? (
            <span className="rounded-md border border-brand-border bg-brand-soft px-2 py-0.5 text-body font-medium text-brand">
              Sẵn sàng
            </span>
          ) : null}
        </div>
      </div>

      <form onSubmit={handleFormSubmit} className="space-y-2.5">
        <textarea
          rows={3}
          value={promptText}
          onChange={(event) => onPromptChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ví dụ: Đi từ Chợ Bến Thành, ghé quán cà phê gần Nhà thờ Đức Bà rồi về Landmark 81"
          aria-label="Mô tả các điểm dừng của bạn"
          className="min-h-[54px] w-full resize-none rounded-xl border border-line bg-surface-muted px-3 py-2 text-body leading-normal text-ink placeholder:text-muted focus-visible:border-brand-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleGps}
              disabled={gpsStatus === 'locating'}
              aria-pressed={gpsPosition !== null}
              className={cn(
                'min-h-11 rounded-lg border px-3 text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60',
                gpsPosition
                  ? 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover'
                  : 'border-line bg-surface-soft text-ink hover:bg-surface-hover',
              )}
            >
              {gpsStatus === 'locating'
                ? 'Đang định vị...'
                : gpsPosition
                  ? 'GPS: Đã bật'
                  : 'GPS'}
            </button>

            {isSpeechSupported ? (
              <button
                type="button"
                onClick={onToggleSpeech}
                aria-pressed={isListening}
                className={cn(
                  'min-h-11 rounded-lg border px-3 text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
                  isListening
                    ? 'border-danger-border bg-danger-soft text-danger hover:bg-danger-soft-hover'
                    : 'border-line bg-surface-soft text-ink hover:bg-surface-hover',
                )}
              >
                {speechLabel}
              </button>
            ) : null}

            <button
              type="button"
              onClick={onToggleManualPanel}
              aria-pressed={isManualPanelOpen}
              className={cn(
                'min-h-11 rounded-lg border px-3 text-body font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring',
                isManualPanelOpen
                  ? 'border-brand-border bg-brand-soft text-brand hover:bg-surface-hover'
                  : 'border-line bg-surface-soft text-ink hover:bg-surface-hover',
              )}
            >
              {isManualPanelOpen ? 'Đóng thủ công' : 'Thêm điểm'}
            </button>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="min-h-12 rounded-lg bg-brand px-4 text-body font-semibold text-white transition hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            {showButtonSpinner ? 'Đang tìm...' : 'Tìm lộ trình'}
          </button>
        </div>
      </form>

      {gpsError ? (
        <p role="status" className="mt-2 text-body text-warning">
          {gpsError}
        </p>
      ) : null}

      {speechError ? (
        <p role="status" className="mt-2 text-body text-warning">
          {speechError}
        </p>
      ) : null}
      {speechStatus === 'transcribing' ? (
        <p role="status" className="mt-2 text-body text-muted">Đang chuyển giọng nói thành văn bản...</p>
      ) : null}

      {showSamplePrompts ? (
        <div className="mt-2.5 border-t border-line pt-2.5">
          <p className="mb-1.5 text-body font-medium uppercase tracking-wider text-muted">
            Thử nhanh lộ trình mẫu
          </p>
          <div className="flex flex-wrap gap-1.5">
            {SAMPLE_PROMPTS.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => onSubmitPrompt(sample.prompt)}
                disabled={isLoading}
                className="min-h-11 rounded-lg border border-line bg-surface-muted px-2.5 py-1.5 text-left text-body text-ink transition hover:border-brand-border hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50"
              >
                {sample.title}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
