# Voice input for the MVP and Android app

**Decision dated 2026-11-28.** Stopra uses ElevenLabs Scribe v2 for Vietnamese speech recognition. The PWA prioritizes route suggestions and may read the recognized sentence back at most once using an on-device Vietnamese voice. The UI always displays the recognized sentence when speech-to-text (STT) succeeds.

## Flow when deployed on EC2

- **Recognition (STT).** The PWA sends a recording to FastAPI through `POST /api/v1/voice/transcribe`. FastAPI forwards it to ElevenLabs Scribe v2 and returns the transcript to the PWA.
- **Route suggestions.** As soon as the transcript arrives, the PWA displays it and submits it to the route-planning flow. Results appear when ready, even while confirmation playback is in progress.
- **Confirmation readback (TTS).** For a transcript such as “Chỉ đường đến Chợ Bến Thành.” (Get directions to Ben Thanh Market), the PWA calls `speechSynthesis.speak()` at most once if a local Vietnamese voice is ready. The device synthesizes and plays the speech locally. This step does not call a TTS API or download audio from EC2.

## Check voice availability without delaying suggestions

- Check voices as soon as the UI is ready using `speechSynthesis.getVoices()` and update on `voiceschanged`. Select only `vi` or `vi-VN` voices with `localService: true`. Route suggestions do not wait for the voice list or playback results. [Web Speech API specification](https://webaudio.github.io/web-speech-api/#speechsynthesis)
- If no suitable voice is available when the transcript arrives, skip readback for that request. Voices loaded later are used only for subsequent requests. If the browser blocks playback or synthesis fails, continue displaying the transcript and suggestions. The MVP plays at most once and has no replay button or requirement to select or install a voice.
- Test the PWA over HTTPS on iOS Safari and Android Chrome. Cover an available Vietnamese voice, a delayed voice list, and playback failure. Verify that suggestions appear independently of readback.

## Android release direction for Google Play

- **React Native app shell.** Hosts the existing Stopra interface, receives device GPS and recording data, and requests and manages location and microphone permissions at the operating-system level.
- **Existing React frontend.** React hooks receive data and permission state through a bridge to the app shell. They feed coordinates and speech data into the existing recognition, suggestion, and map flows. In a regular browser, the frontend continues using Web APIs.
- The bridge contract and frontend embedding approach will be defined when the Android version is implemented.

## Implementation status

The PWA moved confirmation readback to the Web Speech API under [TASK-15](../tasks/TASK-15-browser-local-vietnamese-tts.md). It checks for local Vietnamese voices (`vi` or `vi-VN` with `localService: true`) through `speechSynthesis.getVoices()` and `voiceschanged`, reads at most once independently of route suggestions, and removes the frontend `/api/v1/voice/tts` call and MP3 playback flow. Automated checks (`typecheck`, `vitest`, `build`) cover voice selection, late-loading voices, playback errors, cancellation, and the absence of TTS endpoint calls. Manual HTTPS testing on real devices (iOS Safari and Android Chrome) has not been performed in the local development environment and must be recorded after HTTPS deployment. The backend `/api/v1/voice/tts` endpoint and ElevenLabs configuration remain unchanged outside TASK-15.
