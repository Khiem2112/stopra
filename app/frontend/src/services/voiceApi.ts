import type { TranscriptionResponse } from '../types/voice';
import { ApiClientError, requestJson } from './api';

export async function transcribeAudio(audio: Blob, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append('file', audio, `prompt.${audio.type.split(';')[0].split('/')[1] ?? 'webm'}`);
  const result = await requestJson<TranscriptionResponse | null>('/voice/transcribe', {
    method: 'POST',
    body: form,
    signal,
  });
  const transcript = typeof result?.transcript === 'string' ? result.transcript.trim() : '';
  if (!transcript) {
    throw new ApiClientError('Không nghe thấy giọng nói trong bản ghi.', 'VOICE_NO_SPEECH');
  }
  return transcript;
}
