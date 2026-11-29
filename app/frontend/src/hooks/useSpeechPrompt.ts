import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../services/api';
import { transcribeAudio } from '../services/voiceApi';

type SpeechRecognitionAlternativeLike = {
  transcript: string;
};

type SpeechRecognitionResultLike = {
  0: SpeechRecognitionAlternativeLike;
  isFinal: boolean;
  length: number;
};

type SpeechRecognitionEventLike = {
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionErrorEventLike = {
  error: string;
};

type SpeechRecognitionInstance = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

type SpeechSynthesisUtteranceConstructor = new (text?: string) => SpeechSynthesisUtterance;

export type SpeechStatus = 'idle' | 'requesting' | 'recording' | 'transcribing';

export type UseSpeechPromptResult = {
  isSupported: boolean;
  status: SpeechStatus;
  error: string | null;
  useBrowserFallback: boolean;
  startListening: (onTranscript: (text: string) => void) => void;
  stopListening: () => void;
  cancelListening: () => void;
};

type VoiceTurn = {
  controller: AbortController;
  accepted: boolean;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  recognition?: SpeechRecognitionInstance;
  utterance?: SpeechSynthesisUtterance;
  timer?: number;
};

const RECORDING_FORMATS = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
const MAX_RECORDING_MS = 30_000;

function normalizeLocaleTag(lang: string): string {
  return lang.trim().toLowerCase().replace('_', '-');
}

function isLocalVietnameseVoice(voice: SpeechSynthesisVoice): boolean {
  if (voice.localService !== true || typeof voice.lang !== 'string') {
    return false;
  }
  const normalized = normalizeLocaleTag(voice.lang);
  return normalized === 'vi' || normalized === 'vi-vn';
}

export function selectLocalVietnameseVoice(
  voices: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  const candidates = voices.filter(isLocalVietnameseVoice);
  if (candidates.length === 0) {
    return null;
  }
  return (
    candidates.find((voice) => voice.default) ??
    candidates.find((voice) => normalizeLocaleTag(voice.lang) === 'vi-vn') ??
    candidates[0]
  );
}

function getSpeechSynthesisApi(): SpeechSynthesis | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const synthesis = window.speechSynthesis;
    if (
      synthesis &&
      typeof synthesis.getVoices === 'function' &&
      typeof synthesis.speak === 'function' &&
      typeof synthesis.cancel === 'function'
    ) {
      return synthesis;
    }
  } catch {
    // Restricted browser contexts can reject access to speechSynthesis.
  }
  return null;
}

function getSpeechSynthesisUtteranceConstructor(): SpeechSynthesisUtteranceConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const winRecord = window as unknown as Record<string, unknown>;
    const globalRecord = globalThis as unknown as Record<string, unknown>;
    const candidate = winRecord.SpeechSynthesisUtterance ?? globalRecord.SpeechSynthesisUtterance;
    if (typeof candidate === 'function') {
      return candidate as SpeechSynthesisUtteranceConstructor;
    }
  } catch {
    // Restricted browser contexts can reject access to SpeechSynthesisUtterance.
  }
  return null;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const winRecord = window as unknown as Record<string, unknown>;
  const candidate = winRecord.SpeechRecognition ?? winRecord.webkitSpeechRecognition;
  if (typeof candidate === 'function') {
    return candidate as SpeechRecognitionConstructor;
  }
  return null;
}

function mapSpeechError(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Chưa được cấp quyền micro để nhận giọng nói.';
    case 'no-speech':
      return 'Không nghe thấy giọng nói. Thử nói rõ hơn gần micro.';
    case 'network':
      return 'Nhận giọng nói gặp lỗi kết nối mạng.';
    default:
      return 'Không thể nhận giọng nói lúc này.';
  }
}

function releaseMicrophone(turn: VoiceTurn): void {
  window.clearTimeout(turn.timer);
  turn.stream?.getTracks().forEach((track) => track.stop());
  turn.stream = undefined;
}

function stopUtterance(turn: VoiceTurn): void {
  const utterance = turn.utterance;
  if (!utterance) return;
  utterance.onend = null;
  utterance.onerror = null;
  turn.utterance = undefined;
  try {
    getSpeechSynthesisApi()?.cancel();
  } catch {
    // Browser cancel failures during turn teardown do not affect route planning.
  }
}

function closeTurn(turn: VoiceTurn): void {
  turn.controller.abort();
  const recorder = turn.recorder;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onerror = null;
    recorder.onstop = null;
    if (recorder.state !== 'inactive') recorder.stop();
  }
  const recognition = turn.recognition;
  if (recognition) {
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try {
      recognition.abort();
    } catch {
      // Some browser implementations reject abort after recognition has ended.
    }
  }
  releaseMicrophone(turn);
  stopUtterance(turn);
}

export function useSpeechPrompt(): UseSpeechPromptResult {
  const turnRef = useRef<VoiceTurn | null>(null);
  const localVoiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const [status, setStatus] = useState<SpeechStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [useBrowserFallback, setUseBrowserFallback] = useState(false);
  const canRecord = typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
  const Recognition = getSpeechRecognitionConstructor();

  const cancelListening = useCallback((): void => {
    const turn = turnRef.current;
    turnRef.current = null;
    if (turn) closeTurn(turn);
    setStatus('idle');
  }, []);

  const refreshLocalVoice = useCallback((): void => {
    const synthesis = getSpeechSynthesisApi();
    if (!synthesis) {
      localVoiceRef.current = null;
      return;
    }
    try {
      const voices = synthesis.getVoices();
      localVoiceRef.current = Array.isArray(voices) ? selectLocalVietnameseVoice(voices) : null;
    } catch {
      localVoiceRef.current = null;
    }
  }, []);

  useEffect(() => {
    const synthesis = getSpeechSynthesisApi();
    if (!synthesis) {
      localVoiceRef.current = null;
      return;
    }

    refreshLocalVoice();

    if (
      typeof synthesis.addEventListener === 'function' &&
      typeof synthesis.removeEventListener === 'function'
    ) {
      synthesis.addEventListener('voiceschanged', refreshLocalVoice);
      return () => {
        synthesis.removeEventListener('voiceschanged', refreshLocalVoice);
      };
    }

    const previousHandler = synthesis.onvoiceschanged;
    synthesis.onvoiceschanged = refreshLocalVoice;
    return () => {
      if (synthesis.onvoiceschanged === refreshLocalVoice) {
        synthesis.onvoiceschanged = previousHandler ?? null;
      }
    };
  }, [refreshLocalVoice]);

  useEffect(() => {
    const handlePageHide = (): void => {
      cancelListening();
    };
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        cancelListening();
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      const turn = turnRef.current;
      turnRef.current = null;
      if (turn) closeTurn(turn);
    };
  }, [cancelListening]);

  const stopListening = useCallback((): void => {
    const turn = turnRef.current;
    if (!turn) return;
    if (turn.recorder?.state === 'recording') {
      turn.recorder.stop();
    } else if (turn.recognition) {
      try {
        turn.recognition.stop();
      } catch {
        cancelListening();
        return;
      }
    } else {
      return;
    }
    setStatus('transcribing');
  }, [cancelListening]);

  const startListening = useCallback((onTranscript: (text: string) => void): void => {
    cancelListening();
    if (localVoiceRef.current === null) {
      refreshLocalVoice();
    }
    const turn: VoiceTurn = { controller: new AbortController(), accepted: false };
    turnRef.current = turn;
    const signal = turn.controller.signal;
    const isCurrent = (): boolean => turnRef.current === turn && !signal.aborted;
    setError(null);
    setUseBrowserFallback(false);

    const fail = (message: string, offerBrowser: boolean): void => {
      if (!isCurrent()) return;
      cancelListening();
      setUseBrowserFallback(offerBrowser && Recognition !== null);
      setError(offerBrowser && Recognition
        ? 'Nhận dạng giọng nói tạm gián đoạn. Nhấn lại micro để thử cách khác hoặc nhập bằng bàn phím.'
        : message);
    };

    const acceptTranscript = (transcript: string): void => {
      if (!isCurrent() || turn.accepted) return;
      turn.accepted = true;
      setStatus('idle');
      onTranscript(transcript);
      if (!isCurrent()) return;

      const voice = localVoiceRef.current;
      const synthesis = getSpeechSynthesisApi();
      const Utterance = getSpeechSynthesisUtteranceConstructor();
      if (!voice || !synthesis || !Utterance) {
        if (turnRef.current === turn) {
          turnRef.current = null;
        }
        return;
      }

      let utterance: SpeechSynthesisUtterance;
      try {
        utterance = new Utterance(transcript);
        utterance.voice = voice;
        utterance.lang = voice.lang.trim().replace('_', '-') || 'vi-VN';
      } catch {
        if (turnRef.current === turn) {
          turnRef.current = null;
        }
        return;
      }

      const finishUtterance = (): void => {
        if (turn.utterance !== utterance) return;
        utterance.onend = null;
        utterance.onerror = null;
        turn.utterance = undefined;
        if (turnRef.current === turn) {
          turnRef.current = null;
        }
      };

      utterance.onend = finishUtterance;
      utterance.onerror = finishUtterance;
      turn.utterance = utterance;

      try {
        synthesis.speak(utterance);
      } catch {
        // Blocked playback or synthesis errors are ignored without retrying so planning remains unaffected.
        finishUtterance();
      }
    };

    if (Recognition && (!canRecord || useBrowserFallback)) {
      const recognition = new Recognition();
      turn.recognition = recognition;
      recognition.lang = 'vi-VN';
      recognition.interimResults = false;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        if (!isCurrent() || turn.recognition !== recognition) return;
        const transcript = Array.from(event.results)
          .filter((result) => result.isFinal)
          .map((result) => result[0]?.transcript.trim())
          .filter(Boolean)
          .join(' ');
        if (!transcript) return;
        turn.recognition = undefined;
        acceptTranscript(transcript);
      };
      recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
        if (turn.recognition !== recognition) return;
        turn.recognition = undefined;
        fail(mapSpeechError(event.error), false);
      };
      recognition.onend = () => {
        if (turn.recognition !== recognition) return;
        turn.recognition = undefined;
        fail(mapSpeechError('no-speech'), false);
      };
      try {
        recognition.start();
        setStatus('recording');
      } catch {
        turn.recognition = undefined;
        fail('Không thể khởi động micro. Bạn vẫn có thể nhập hành trình.', false);
      }
      return;
    }

    if (!canRecord) {
      fail('Trình duyệt không hỗ trợ nhập bằng giọng nói.', false);
      return;
    }

    const processRecording = async (audio: Blob): Promise<void> => {
      try {
        if (!audio.size) {
          fail('Không nghe thấy giọng nói. Hãy thử nói lại.', false);
          return;
        }
        acceptTranscript(await transcribeAudio(audio, signal));
      } catch (cause: unknown) {
        const isSilent = cause instanceof ApiClientError && cause.code === 'VOICE_NO_SPEECH';
        fail(
          isSilent
            ? 'Không nghe thấy giọng nói. Hãy thử nói lại.'
            : 'Không thể chuyển bản ghi thành văn bản. Hãy thử lại hoặc nhập hành trình.',
          !isSilent,
        );
      }
    };

    const startRecording = async (): Promise<void> => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!isCurrent()) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        turn.stream = stream;
        const mimeType = RECORDING_FORMATS.find((format) => MediaRecorder.isTypeSupported(format));
        const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
        turn.recorder = recorder;
        const chunks: Blob[] = [];
        recorder.ondataavailable = ({ data }: BlobEvent) => {
          if (data.size) chunks.push(data);
        };
        recorder.onerror = () => fail('Không thể ghi âm. Hãy thử lại hoặc nhập hành trình.', true);
        recorder.onstop = () => {
          releaseMicrophone(turn);
          turn.recorder = undefined;
          if (!isCurrent()) return;
          setStatus('transcribing');
          const type = chunks[0]?.type || recorder.mimeType || mimeType;
          void processRecording(new Blob(chunks, { type }));
        };
        recorder.start();
        turn.timer = window.setTimeout(stopListening, MAX_RECORDING_MS);
        setStatus('recording');
      } catch (cause: unknown) {
        const denied = cause instanceof DOMException && cause.name === 'NotAllowedError';
        fail(
          denied
            ? 'Hãy cấp quyền micro hoặc nhập hành trình bằng văn bản.'
            : 'Không thể khởi động micro. Bạn vẫn có thể nhập hành trình.',
          !denied,
        );
      }
    };

    setStatus('requesting');
    void startRecording();
  }, [Recognition, canRecord, cancelListening, refreshLocalVoice, stopListening, useBrowserFallback]);

  return {
    isSupported: canRecord || Recognition !== null,
    status,
    error,
    useBrowserFallback,
    startListening,
    stopListening,
    cancelListening,
  };
}
