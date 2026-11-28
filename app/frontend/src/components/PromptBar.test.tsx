import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UseGeolocationResult } from '../hooks/useGeolocation';
import { SAMPLE_PROMPTS } from '../lib/format';
import { PromptBar } from './PromptBar';

afterEach(() => {
  cleanup();
});

function createGpsMock(overrides: Partial<UseGeolocationResult> = {}): UseGeolocationResult {
  return {
    position: null,
    status: 'idle',
    error: null,
    requestLocation: vi.fn().mockResolvedValue(null),
    clearLocation: vi.fn(),
    requestCurrentPosition: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    cancelCurrentPosition: vi.fn(),
    trackedPosition: null,
    trackingStatus: 'off',
    trackingError: null,
    isTracking: false,
    isStale: false,
    isInaccurate: false,
    startTracking: vi.fn(),
    stopTracking: vi.fn(),
    ...overrides,
  };
}

describe('PromptBar', () => {
  it('shows send button only when input has non-whitespace content and submits prompt', () => {
    const onSubmitPrompt = vi.fn();
    const { rerender } = render(
      <PromptBar
        promptText="   "
        onPromptChange={vi.fn()}
        onSubmitPrompt={onSubmitPrompt}
        uiStatus="idle"
        loadingStage="none"
        gps={createGpsMock()}
        onToggleGps={vi.fn()}
        onRecenterGps={vi.fn()}
        isSpeechSupported
        speechStatus="idle"
        speechError={null}
        useBrowserFallback={false}
        onToggleSpeech={vi.fn()}
        isManualPanelOpen={false}
        onToggleManualPanel={vi.fn()}
        healthStatus={null}
      />,
    );

    expect(screen.getByRole('textbox', { name: 'Bạn muốn đi đâu?' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Tìm lộ trình' })).toBeNull();

    rerender(
      <PromptBar
        promptText="Đi từ Chợ Bến Thành đến Landmark 81"
        onPromptChange={vi.fn()}
        onSubmitPrompt={onSubmitPrompt}
        uiStatus="idle"
        loadingStage="none"
        gps={createGpsMock()}
        onToggleGps={vi.fn()}
        onRecenterGps={vi.fn()}
        isSpeechSupported
        speechStatus="idle"
        speechError={null}
        useBrowserFallback={false}
        onToggleSpeech={vi.fn()}
        isManualPanelOpen={false}
        onToggleManualPanel={vi.fn()}
        healthStatus={null}
      />,
    );

    const sendButton = screen.getByRole('button', { name: 'Tìm lộ trình' });
    fireEvent.click(sendButton);
    expect(onSubmitPrompt).toHaveBeenCalledTimes(1);
  });

  it('shows text feedback for all voice states and lets active mic button stop recording', () => {
    const onToggleSpeech = vi.fn();
    const baseProps = {
      promptText: '',
      onPromptChange: vi.fn(),
      onSubmitPrompt: vi.fn(),
      uiStatus: 'idle' as const,
      loadingStage: 'none' as const,
      gps: createGpsMock(),
      onToggleGps: vi.fn(),
      onRecenterGps: vi.fn(),
      isSpeechSupported: true,
      speechError: null,
      useBrowserFallback: false,
      onToggleSpeech,
      isManualPanelOpen: false,
      onToggleManualPanel: vi.fn(),
      healthStatus: null,
    };

    const { rerender } = render(<PromptBar {...baseProps} speechStatus="requesting" />);
    expect(screen.getByText('Đang mở micro...')).toBeDefined();

    rerender(<PromptBar {...baseProps} speechStatus="recording" />);
    expect(screen.getByText('Đang nghe... Nhấn nút micro để dừng ghi âm.')).toBeDefined();
    const stopButton = screen.getByRole('button', { name: 'Dừng nghe' });
    expect(stopButton.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(stopButton);
    expect(onToggleSpeech).toHaveBeenCalledTimes(1);

    rerender(<PromptBar {...baseProps} speechStatus="transcribing" />);
    expect(screen.getByText('Đang nhận dạng giọng nói...')).toBeDefined();

    rerender(
      <PromptBar
        {...baseProps}
        speechStatus="idle"
        speechError="Hãy cấp quyền micro hoặc nhập hành trình bằng văn bản."
      />,
    );
    expect(
      screen.getByText('Hãy cấp quyền micro hoặc nhập hành trình bằng văn bản.'),
    ).toBeDefined();
  });

  it('opens options menu with sample trips, GPS actions, manual search, history link and Escape close', () => {
    const onSubmitPrompt = vi.fn();
    const onToggleManualPanel = vi.fn();
    const onRecenterGps = vi.fn();
    const gps = createGpsMock({
      trackedPosition: {
        lat: 10.776,
        lng: 106.7,
        accuracy: 15,
        timestamp: Date.now(),
        label: 'Vị trí hiện tại (GPS)',
      },
      trackingStatus: 'tracking',
      isTracking: true,
    });

    render(
      <PromptBar
        promptText=""
        onPromptChange={vi.fn()}
        onSubmitPrompt={onSubmitPrompt}
        uiStatus="idle"
        loadingStage="none"
        gps={gps}
        onToggleGps={vi.fn()}
        onRecenterGps={onRecenterGps}
        isSpeechSupported={false}
        speechStatus="idle"
        speechError={null}
        useBrowserFallback={false}
        onToggleSpeech={vi.fn()}
        isManualPanelOpen={false}
        onToggleManualPanel={onToggleManualPanel}
        healthStatus={null}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Giọng nói' })).toBeNull();

    const optionsButton = screen.getByRole('button', { name: 'Tùy chọn' });
    expect(optionsButton.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(optionsButton);
    expect(optionsButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog', { name: 'Menu tùy chọn' })).toBeDefined();
    expect(screen.getByText('Gợi ý chuyến đi')).toBeDefined();
    expect(screen.queryByText('Thử nhanh lộ trình mẫu')).toBeNull();

    const historyLink = screen.getByRole('link', { name: 'Du lịch một ngày và lịch sử' });
    expect(historyLink.getAttribute('href')).toBe('/day');

    fireEvent.click(screen.getByRole('button', { name: 'Dừng theo dõi GPS' }));
    expect(gps.stopTracking).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Về vị trí GPS' }));
    expect(onRecenterGps).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Menu tùy chọn' })).toBeNull();

    fireEvent.click(optionsButton);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Menu tùy chọn' })).toBeNull();
    expect(document.activeElement).toBe(optionsButton);

    fireEvent.click(optionsButton);
    fireEvent.click(screen.getByRole('button', { name: SAMPLE_PROMPTS[0].title }));
    expect(onSubmitPrompt).toHaveBeenCalledWith(SAMPLE_PROMPTS[0].prompt);
    expect(screen.queryByRole('dialog', { name: 'Menu tùy chọn' })).toBeNull();

    fireEvent.click(optionsButton);
    fireEvent.click(screen.getByRole('button', { name: 'Tìm điểm thủ công' }));
    expect(onToggleManualPanel).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard ArrowDown navigation, outside click close, and inline GPS error feedback', () => {
    const gps = createGpsMock({
      error: 'Trình duyệt chưa cấp quyền GPS.',
    });

    render(
      <div>
        <button type="button">Outside Element</button>
        <PromptBar
          promptText=""
          onPromptChange={vi.fn()}
          onSubmitPrompt={vi.fn()}
          uiStatus="idle"
          loadingStage="none"
          gps={gps}
          onToggleGps={vi.fn()}
          onRecenterGps={vi.fn()}
          isSpeechSupported
          speechStatus="idle"
          speechError={null}
          useBrowserFallback={false}
          onToggleSpeech={vi.fn()}
          isManualPanelOpen={false}
          onToggleManualPanel={vi.fn()}
          healthStatus={null}
        />
      </div>,
    );

    expect(screen.getByText('Trình duyệt chưa cấp quyền GPS.')).toBeDefined();

    const optionsButton = screen.getByRole('button', { name: 'Tùy chọn' });
    fireEvent.click(optionsButton);

    const dialog = screen.getByRole('dialog', { name: 'Menu tùy chọn' });
    const firstFocused = document.activeElement;
    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    expect(document.activeElement).not.toBe(firstFocused);

    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside Element' }));
    expect(screen.queryByRole('dialog', { name: 'Menu tùy chọn' })).toBeNull();
  });
});
