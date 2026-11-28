import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { MapCanvas } from '../components/MapCanvas';
import type { TripPlanResponse } from '../types/trip';
import { selectLocalVietnameseVoice } from './useSpeechPrompt';

vi.mock('../components/MapCanvas', () => ({ MapCanvas: vi.fn(() => null) }));
vi.mock('../components/TripSheet', () => ({ TripSheet: () => null }));

const TRANSCRIPT = 'Chỉ đường đến Chợ Bến Thành.';
const NEW_TRANSCRIPT = 'Đi từ Nguyễn Huệ đến Landmark 81.';
const STOPS: TripPlanResponse['geometry'] = {
  type: 'LineString', coordinates: [[106.69, 10.77], [106.7, 10.78]],
};

const stopTrack = vi.fn();
const requestMicrophone = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
const network = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();

function createMockVoice(
  overrides: Partial<SpeechSynthesisVoice> & { lang: string; localService: boolean },
): SpeechSynthesisVoice {
  return {
    default: false,
    lang: overrides.lang,
    localService: overrides.localService,
    name: overrides.name ?? `Voice ${overrides.lang}`,
    voiceURI: overrides.voiceURI ?? `uri-${overrides.lang}`,
  };
}

const LOCAL_VI_VN_VOICE = createMockVoice({
  name: 'Linh',
  lang: 'vi-VN',
  localService: true,
});
const LOCAL_VI_VOICE = createMockVoice({
  name: 'An',
  lang: 'vi',
  localService: true,
});
const REMOTE_VI_VOICE = createMockVoice({
  name: 'Google Vietnamese Remote',
  lang: 'vi-VN',
  localService: false,
  default: true,
});
const LOCAL_EN_VOICE = createMockVoice({
  name: 'Samantha',
  lang: 'en-US',
  localService: true,
  default: true,
});

class MockSpeechSynthesisUtterance {
  text: string;
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(text = '') {
    this.text = text;
  }
}

type MockSpeechSynthesis = {
  voices: SpeechSynthesisVoice[];
  spoken: MockSpeechSynthesisUtterance[];
  getVoices: ReturnType<typeof vi.fn<() => SpeechSynthesisVoice[]>>;
  speak: ReturnType<typeof vi.fn<(utterance: MockSpeechSynthesisUtterance) => void>>;
  cancel: ReturnType<typeof vi.fn<() => void>>;
  addEventListener: ReturnType<typeof vi.fn<(type: string, listener: EventListener) => void>>;
  removeEventListener: ReturnType<typeof vi.fn<(type: string, listener: EventListener) => void>>;
  onvoiceschanged: (() => void) | null;
  dispatchVoicesChanged: () => void;
};

function createMockSpeechSynthesis(
  initialVoices: SpeechSynthesisVoice[] = [REMOTE_VI_VOICE, LOCAL_EN_VOICE, LOCAL_VI_VN_VOICE],
): MockSpeechSynthesis {
  const listeners = new Set<EventListener>();
  const synth: MockSpeechSynthesis = {
    voices: [...initialVoices],
    spoken: [],
    onvoiceschanged: null,
    getVoices: vi.fn(() => synth.voices),
    speak: vi.fn((utterance: MockSpeechSynthesisUtterance) => {
      synth.spoken.push(utterance);
    }),
    cancel: vi.fn(),
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      if (type === 'voiceschanged') {
        listeners.add(listener);
      }
    }),
    removeEventListener: vi.fn((type: string, listener: EventListener) => {
      if (type === 'voiceschanged') {
        listeners.delete(listener);
      }
    }),
    dispatchVoicesChanged(): void {
      const event = new Event('voiceschanged');
      for (const listener of listeners) {
        listener(event);
      }
      synth.onvoiceschanged?.();
    },
  };
  return synth;
}

class Recorder {
  static isTypeSupported(mime: string): boolean { return mime.startsWith('audio/webm'); }

  readonly mimeType: string;
  state = 'inactive';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;

  constructor(_stream: MediaStream, options: MediaRecorderOptions) {
    this.mimeType = options.mimeType ?? '';
  }

  start(): void { this.state = 'recording'; }

  stop(): void {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['clip'], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
}

class BrowserRecognition {
  static attempted = vi.fn();
  static current: BrowserRecognition;
  onresult?: (event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
  onend?: () => void;

  start(): void {
    BrowserRecognition.current = this;
    BrowserRecognition.attempted();
  }

  stop(): void { /* Simulated recognition stops asynchronously. */ }

  abort(): void { /* Simulated recognition ends immediately. */ }
}

function route(id: string): Response {
  return Response.json({
    status: 'planned', trip_id: id, routing_mode: 'osrm', stops: [],
    geometry: id === 'old' ? { ...STOPS, coordinates: [[1, 1], [2, 2]] } : STOPS,
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function record(label = 'Giọng nói'): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: label }));
  await screen.findByRole('button', { name: 'Dừng nghe' });
}

function stopRecording(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Dừng nghe' }));
}

function callsTo(endpoint: string): RequestInit[] {
  return network.mock.calls
    .filter(([path]) => path.endsWith(endpoint))
    .map(([, init]) => init ?? {});
}

let mockSpeechSynthesis: MockSpeechSynthesis;

beforeEach(() => {
  mockSpeechSynthesis = createMockSpeechSynthesis();
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('SpeechRecognition', BrowserRecognition);
  vi.stubGlobal('speechSynthesis', mockSpeechSynthesis);
  vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);
  vi.stubGlobal('fetch', network);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true, value: { getUserMedia: requestMicrophone },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  network.mockReset();
  vi.clearAllMocks();
});

describe('selectLocalVietnameseVoice', () => {
  it('selects only local vi or vi-VN voices and rejects remote or non-Vietnamese voices', () => {
    expect(selectLocalVietnameseVoice([REMOTE_VI_VOICE, LOCAL_EN_VOICE])).toBeNull();
    expect(selectLocalVietnameseVoice([
      createMockVoice({ lang: 'vi-US', localService: true }),
    ])).toBeNull();
    expect(selectLocalVietnameseVoice([REMOTE_VI_VOICE, LOCAL_EN_VOICE, LOCAL_VI_VOICE])).toBe(LOCAL_VI_VOICE);
    expect(selectLocalVietnameseVoice([LOCAL_VI_VOICE, LOCAL_VI_VN_VOICE])).toBe(LOCAL_VI_VN_VOICE);
    const androidLocalVi = createMockVoice({ lang: 'vi_VN', localService: true });
    expect(selectLocalVietnameseVoice([REMOTE_VI_VOICE, androidLocalVi])).toBe(androidLocalVi);
  });
});

describe('voice prompt and local Vietnamese TTS', () => {
  it.each(['audio/webm;codecs=opus', 'audio/mp4'])(
    'records %s, plans immediately, speaks once with local Vietnamese voice, and never calls /voice/tts',
    async (mime) => {
      const mimeSupport = vi.spyOn(Recorder, 'isTypeSupported').mockImplementation((value) => value === mime);
      try {
        network.mockImplementation(async (path, init) => {
          if (path.endsWith('/voice/transcribe')) {
            expect(stopTrack).toHaveBeenCalledOnce();
            expect(init?.body).toBeInstanceOf(FormData);
            expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
            expect((init?.body as FormData).get('file')).toMatchObject({ type: mime });
            return Response.json({ transcript: TRANSCRIPT });
          }
          if (path.endsWith('/trips/plan')) return route('new');
          return Response.json({});
        });

        render(createElement(App));
        expect(mockSpeechSynthesis.getVoices).toHaveBeenCalled();

        await record();
        expect(screen.getByRole('button', { name: 'Dừng nghe' }).getAttribute('aria-pressed')).toBe('true');
        stopRecording();

        await waitFor(() =>
          expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
        );
        expect(screen.getByRole('textbox')).toHaveProperty('value', TRANSCRIPT);
        expect(callsTo('/trips/plan')).toHaveLength(1);
        expect(callsTo('/trips/plan')[0].body).toBe(JSON.stringify({ prompt: TRANSCRIPT }));
        expect(callsTo('/voice/tts')).toHaveLength(0);

        expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
        expect(mockSpeechSynthesis.spoken[0].text).toBe(TRANSCRIPT);
        expect(mockSpeechSynthesis.spoken[0].voice).toBe(LOCAL_VI_VN_VOICE);
        expect(mockSpeechSynthesis.spoken[0].lang).toBe('vi-VN');
        expect(screen.queryByRole('button', { name: /phát lại|nghe lại/i })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
      } finally {
        mimeSupport.mockRestore();
      }
    },
  );

  it('plans normally without speaking when speechSynthesis API is unavailable', async () => {
    vi.stubGlobal('speechSynthesis', undefined);
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) return Response.json({ transcript: TRANSCRIPT });
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    render(createElement(App));
    await record();
    stopRecording();

    await waitFor(() =>
      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
    );
    expect(screen.getByRole('textbox')).toHaveProperty('value', TRANSCRIPT);
    expect(callsTo('/trips/plan')).toHaveLength(1);
    expect(callsTo('/voice/tts')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('skips speaking when only remote Vietnamese or non-Vietnamese voices exist', async () => {
    mockSpeechSynthesis = createMockSpeechSynthesis([REMOTE_VI_VOICE, LOCAL_EN_VOICE]);
    vi.stubGlobal('speechSynthesis', mockSpeechSynthesis);
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) return Response.json({ transcript: TRANSCRIPT });
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    render(createElement(App));
    await record();
    stopRecording();

    await waitFor(() =>
      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
    );
    expect(screen.getByRole('textbox')).toHaveProperty('value', TRANSCRIPT);
    expect(mockSpeechSynthesis.speak).not.toHaveBeenCalled();
    expect(callsTo('/voice/tts')).toHaveLength(0);
  });

  it('does not speak an old transcript when voices load late, and uses them only for the next turn', async () => {
    mockSpeechSynthesis = createMockSpeechSynthesis([]);
    vi.stubGlobal('speechSynthesis', mockSpeechSynthesis);
    let transcribeCount = 0;
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) {
        transcribeCount += 1;
        return Response.json({ transcript: transcribeCount === 1 ? TRANSCRIPT : NEW_TRANSCRIPT });
      }
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    render(createElement(App));
    await record();
    stopRecording();

    await waitFor(() =>
      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
    );
    expect(screen.getByRole('textbox')).toHaveProperty('value', TRANSCRIPT);
    expect(mockSpeechSynthesis.speak).not.toHaveBeenCalled();

    act(() => {
      mockSpeechSynthesis.voices = [REMOTE_VI_VOICE, LOCAL_VI_VOICE];
      mockSpeechSynthesis.dispatchVoicesChanged();
    });
    expect(mockSpeechSynthesis.speak).not.toHaveBeenCalled();

    await record();
    stopRecording();

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveProperty('value', NEW_TRANSCRIPT));
    expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
    expect(mockSpeechSynthesis.spoken[0].text).toBe(NEW_TRANSCRIPT);
    expect(mockSpeechSynthesis.spoken[0].voice).toBe(LOCAL_VI_VOICE);
    expect(callsTo('/voice/tts')).toHaveLength(0);
  });

  it.each(['throw', 'onerror'])(
    'keeps transcript and route without retrying when speech synthesis fails via %s',
    async (failureMode) => {
      if (failureMode === 'throw') {
        mockSpeechSynthesis.speak.mockImplementationOnce(() => {
          throw new DOMException('Playback blocked', 'NotAllowedError');
        });
      }
      network.mockImplementation(async (path) => {
        if (path.endsWith('/voice/transcribe')) return Response.json({ transcript: TRANSCRIPT });
        if (path.endsWith('/trips/plan')) return route('new');
        return Response.json({});
      });

      render(createElement(App));
      await record();
      stopRecording();

      await waitFor(() =>
        expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
      );
      expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();

      if (failureMode === 'onerror') {
        act(() => {
          mockSpeechSynthesis.spoken[0].onerror?.(new Event('error'));
        });
      }

      expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
      expect(screen.getByRole('textbox')).toHaveProperty('value', TRANSCRIPT);
      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(callsTo('/voice/tts')).toHaveLength(0);
    },
  );

  it.each(['resolve', 'reject'])(
    'stops active speech, ignores stale callbacks, and ignores a canceled plan that may %s late',
    async (lateResult) => {
      const oldPlan = deferred<Response>();
      network.mockImplementation(async (path, init) => {
        if (path.endsWith('/voice/transcribe')) {
          return Response.json({
            transcript: callsTo('/voice/transcribe').length === 1 ? TRANSCRIPT : NEW_TRANSCRIPT,
          });
        }
        if (path.endsWith('/trips/plan')) {
          return String(init?.body).includes(TRANSCRIPT) ? oldPlan.promise : route('new');
        }
        return Response.json({});
      });

      const { unmount } = render(createElement(App));
      await record();
      stopRecording();
      await waitFor(() => expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce());

      const firstUtterance = mockSpeechSynthesis.spoken[0];
      const staleOnEnd = firstUtterance.onend;
      const staleOnError = firstUtterance.onerror;
      const [plan] = callsTo('/trips/plan');
      expect(plan.signal?.aborted).toBe(false);

      await record();
      expect(mockSpeechSynthesis.cancel).toHaveBeenCalledOnce();
      expect(plan.signal?.aborted).toBe(true);
      expect(firstUtterance.onend).toBeNull();
      expect(firstUtterance.onerror).toBeNull();

      stopRecording();
      await waitFor(() =>
        expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
      );
      expect(mockSpeechSynthesis.speak).toHaveBeenCalledTimes(2);
      expect(mockSpeechSynthesis.spoken[1].text).toBe(NEW_TRANSCRIPT);

      act(() => {
        staleOnEnd?.(new Event('end'));
        staleOnError?.(new Event('error'));
      });
      await act(async () => {
        if (lateResult === 'resolve') oldPlan.resolve(route('old'));
        else oldPlan.reject(new Error('Network closed'));
      });

      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined);
      expect(screen.getByRole('textbox')).toHaveProperty('value', NEW_TRANSCRIPT);

      unmount();
      expect(mockSpeechSynthesis.cancel).toHaveBeenCalledTimes(2);
      expect(callsTo('/voice/tts')).toHaveLength(0);
    },
  );

  it('stops active speech on pagehide, visibilitychange hidden, and unmount and removes listeners', async () => {
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) return Response.json({ transcript: TRANSCRIPT });
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    const { unmount } = render(createElement(App));
    expect(mockSpeechSynthesis.addEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function));

    await record();
    stopRecording();
    await waitFor(() => expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce());

    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(mockSpeechSynthesis.cancel).toHaveBeenCalledOnce();

    await record();
    stopRecording();
    await waitFor(() => expect(mockSpeechSynthesis.speak).toHaveBeenCalledTimes(2));

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(mockSpeechSynthesis.cancel).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }

    await record();
    stopRecording();
    await waitFor(() => expect(mockSpeechSynthesis.speak).toHaveBeenCalledTimes(3));

    unmount();
    expect(mockSpeechSynthesis.cancel).toHaveBeenCalledTimes(3);
    expect(mockSpeechSynthesis.removeEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function));
  });

  it('aborts an unfinished transcription and ignores its late result without speaking it', async () => {
    const late = deferred<Response>();
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) {
        return callsTo('/voice/transcribe').length === 1
          ? late.promise
          : Response.json({ transcript: NEW_TRANSCRIPT });
      }
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    render(createElement(App));
    await record();
    stopRecording();
    await waitFor(() => expect(callsTo('/voice/transcribe')).toHaveLength(1));

    await record('Nói lại');
    expect(callsTo('/voice/transcribe')[0].signal?.aborted).toBe(true);
    stopRecording();
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveProperty('value', NEW_TRANSCRIPT));

    await act(async () => late.resolve(Response.json({ transcript: TRANSCRIPT })));
    expect(callsTo('/trips/plan')).toHaveLength(1);
    expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
    expect(mockSpeechSynthesis.spoken[0].text).toBe(NEW_TRANSCRIPT);
    expect(callsTo('/voice/tts')).toHaveLength(0);
  });

  it('keeps the typed prompt, uses browser speech fallback with shared TTS branch, and supports typed submission', async () => {
    network.mockImplementation(async (path) => {
      if (path.endsWith('/voice/transcribe')) {
        return Response.json({ code: 'VOICE_UNAVAILABLE' }, { status: 503 });
      }
      if (path.endsWith('/trips/plan')) return route('new');
      return Response.json({});
    });

    render(createElement(App));
    const prompt = screen.getByRole('textbox');
    fireEvent.change(prompt, { target: { value: 'Bản nháp hành trình' } });
    await record();
    stopRecording();

    const retry = await screen.findByRole('button', { name: 'Dùng nhận dạng trình duyệt' });
    expect(prompt).toHaveProperty('value', 'Bản nháp hành trình');
    fireEvent.click(retry);
    expect(BrowserRecognition.attempted).toHaveBeenCalledOnce();

    act(() => {
      BrowserRecognition.current.onresult?.({
        results: [{ isFinal: true, 0: { transcript: TRANSCRIPT } }],
      });
    });

    await waitFor(() =>
      expect(MapCanvas).toHaveBeenLastCalledWith(expect.objectContaining({ geometry: STOPS }), undefined),
    );
    expect(prompt).toHaveProperty('value', TRANSCRIPT);
    expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
    expect(mockSpeechSynthesis.spoken[0].text).toBe(TRANSCRIPT);
    expect(mockSpeechSynthesis.spoken[0].voice).toBe(LOCAL_VI_VN_VOICE);

    fireEvent.change(prompt, { target: { value: NEW_TRANSCRIPT } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm lộ trình' }));
    await waitFor(() => expect(callsTo('/trips/plan')).toHaveLength(2));
    expect(mockSpeechSynthesis.cancel).toHaveBeenCalledOnce();
    expect(mockSpeechSynthesis.speak).toHaveBeenCalledOnce();
    expect(callsTo('/voice/tts')).toHaveLength(0);
  });

  it('routes single-place voice transcripts to /geocode and aborts stale geocode when speaking again', async () => {
    const firstGeocode = deferred<Response>();
    const geocodeSignals: (AbortSignal | undefined)[] = [];
    let transcribeIndex = 0;

    network.mockImplementation(async (path, init) => {
      if (path.endsWith('/voice/transcribe')) {
        transcribeIndex += 1;
        return Response.json({
          transcript: transcribeIndex === 1 ? 'Chợ Bến Thành.' : 'Landmark 81.',
        });
      }
      if (path.includes('/geocode')) {
        geocodeSignals.push(init?.signal ?? undefined);
        if (geocodeSignals.length === 1) {
          return firstGeocode.promise;
        }
        return Response.json({
          query: 'Landmark 81',
          normalized_query: 'landmark 81',
          candidates: [
            {
              id: 81,
              name: 'Landmark 81',
              category: 'landmark',
              address: '720A Điện Biên Phủ, Bình Thạnh',
              lat: 10.7949,
              lng: 106.7219,
              confidence: 0.99,
              distance_meters: null,
              source: 'postgis_direct',
            },
          ],
          resolved: true,
          best_match: {
            id: 81,
            name: 'Landmark 81',
            category: 'landmark',
            address: '720A Điện Biên Phủ, Bình Thạnh',
            lat: 10.7949,
            lng: 106.7219,
            confidence: 0.99,
            distance_meters: null,
            source: 'postgis_direct',
          },
          cache_hit: false,
          needs_disambiguation: false,
        });
      }
      return Response.json({});
    });

    render(createElement(App));

    await record();
    stopRecording();
    await waitFor(() => expect(geocodeSignals).toHaveLength(1));
    expect(callsTo('/trips/plan')).toHaveLength(0);

    // Start a second voice turn before the first geocode finishes
    await record();
    expect(geocodeSignals[0]?.aborted).toBe(true);
    stopRecording();

    expect(await screen.findByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(callsTo('/trips/plan')).toHaveLength(0);

    // Resolve stale first geocode late; it must not overwrite Landmark 81
    await act(async () => {
      firstGeocode.resolve(
        Response.json({
          query: 'Chợ Bến Thành',
          normalized_query: 'cho ben thanh',
          candidates: [
            {
              id: 10,
              name: 'Chợ Bến Thành',
              category: 'market',
              address: 'Lê Lợi, Quận 1',
              lat: 10.7725,
              lng: 106.698,
              confidence: 0.99,
              distance_meters: null,
              source: 'postgis_direct',
            },
          ],
          resolved: true,
          best_match: {
            id: 10,
            name: 'Chợ Bến Thành',
            category: 'market',
            address: 'Lê Lợi, Quận 1',
            lat: 10.7725,
            lng: 106.698,
            confidence: 0.99,
            distance_meters: null,
            source: 'postgis_direct',
          },
          cache_hit: false,
          needs_disambiguation: false,
        }),
      );
    });

    expect(screen.getByRole('heading', { name: 'Landmark 81' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Chợ Bến Thành' })).toBeNull();
    expect(callsTo('/trips/plan')).toHaveLength(0);
  });
});
