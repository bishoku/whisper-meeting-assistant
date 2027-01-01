# Whisper Meeting Assistant

<p align="center">
  <strong>Private, 100% Offline AI Meeting Transcription & Speaker Diarization for macOS</strong>
  <br />
  <em>Powered by TinyASR, Nemotron 3 Diarization, and Tauri v2</em>
</p>

<p align="center">
  <a href="https://github.com/bishoku/whisper-meeting-assistant/releases/latest">
    <img src="https://img.shields.io/github/v/release/bishoku/whisper-meeting-assistant?label=Download%20macOS%20DMG&style=for-the-badge&color=blue" alt="Download DMG" />
  </a>
</p>

<p align="center">
  <a href="https://crates.io/crates/tauri-plugin-whisper-core">
    <img src="https://img.shields.io/crates/v/tauri-plugin-whisper-core.svg?style=flat-square&label=crates.io" alt="Crates.io" />
  </a>
  <a href="https://www.npmjs.com/package/tauri-plugin-whisper-react">
    <img src="https://img.shields.io/npm/v/tauri-plugin-whisper-react.svg?style=flat-square&label=npm" alt="npm" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-green.svg?style=flat-square" alt="License: MIT" />
  </a>
  <a href="https://github.com/bishoku/whisper-meeting-assistant/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/bishoku/whisper-meeting-assistant/ci.yml?style=flat-square&label=CI" alt="CI Status" />
  </a>
</p>

---

## Overview

**Whisper Meeting Assistant** is a desktop application designed for privacy-conscious professionals who want automated meeting transcripts without sending confidential audio to third-party cloud servers. Speech recognition runs locally on your Mac.

---

## Installing the macOS app

Use the arm64 DMG for Apple Silicon running macOS 15 or later. Drag Whisper Meeting Assistant to Applications, open it and select an audio source. Allow microphone access for your voice, Screen & System Audio Recording for app audio, or both for a combined meeting. If macOS asks you to reopen the app, do so. Select the target app before starting an app recording.

The app includes Turkish and English TinyASR models, internal VAD and Nemotron 3. Transcription requires no separate model download, login, API key or developer tools.

### Import an audio recording

In **New meeting**, select **Import audio** or drop one mono or stereo WAV, M4A or MP3 file on the setup screen. Review the title, local date and time, and spoken language, then select **Create meeting**. macOS decodes supported files locally. Transcription does not require microphone or screen recording permission, an LLM, or a separate converter. Stereo recordings are mixed down before speaker identification.

**Keep an audio copy** stores a separate 16 kHz mono WAV for playback and later transcription (about 115 MB per hour). Otherwise only the transcript and meeting metadata are saved. Deleting the imported entry or its audio leaves the original file untouched. The import reads the decoded samples into memory, roughly 230 MB per hour in addition to the models. Cancellation takes effect at a processing boundary.

### Language settings

**Ayarlar → Transkript → Uygulama dili** switches the interface between Turkish (initial default) and English. The default spoken language follows the app unless you choose a fixed language. Select the spoken language on the new meeting screen. Each archive entry remembers that choice. Re-transcribing a recording lets you correct it. Older recordings default to Turkish. The app loads one language pack at a time and does not auto-detect or switch languages mid-meeting.

Meeting notes and the live assistant have independent output settings. Each can follow the app, follow the spoken language or use a fixed language. Archive chat shares the live assistant preference. Existing explicit language choices are preserved. Default system instructions stay in English. Changing languages does not translate stored content.

### Optional voice profiles

**Settings → Voice profiles** enables local speaker suggestions. This starts off disabled. Obtain permission from participants before enabling or enrolling them. Use speaker separation with app audio. The local microphone and unknown speakers are excluded.

- Click a speaker name during a meeting or in an archive entry with audio. Open **Recognize in future meetings**, enter a name or select a profile, confirm permission and choose **Save profile and apply name**. A normal rename does not enroll anyone. Enrollment needs at least three separate turns of 2.5 seconds each.
- Live matching runs after five usable turns, with one retry after ten. Confirm or dismiss each suggestion. Choose **Identify speakers** to query an existing recording. No automatic assignment occurs. Confirmed names become part of the transcript and may appear in data sent to a configured LLM.
- Even without a saved recording, live recognition can temporarily hold up to ten four-second app-audio excerpts per remote speaker in RAM. These are cleared at meeting end. The profile vault stores names, source meeting identifiers and normalized voice features under AES-256-GCM with a macOS Keychain key. Up to eight approved meeting samples are kept per profile. Enrolling again from the same meeting replaces its previous sample. Audio and vectors are never sent to the LLM.
- Deleting a meeting does not remove a separately saved profile. Rename, delete or clear profiles in settings. Disabling suggestions preserves profiles. Changing a profile does not rewrite meeting history. Voice matching is approximate and unsuitable for authentication.

### Optional meeting notes

1. Open **Ayarlar → Toplantı notları → Sağlayıcı ekle**. Choose OpenAI with an API key and model ID, or an OpenAI-compatible Chat Completions server. Use an HTTPS API base such as `https://llm.example.org/v1` or a loopback URL such as `http://localhost:11434/v1`. Authentication is optional for custom servers. Keys are stored in macOS Keychain. To change a server address, add a new provider. **Modelleri getir** queries `GET /models` under the API base. Choose a chat model or use **Elle gir** even if the list is available. **Bağlantıyı test et** sends a short, potentially billable Chat Completions request without meeting data. Neither action saves credentials.
2. Save a shared system instruction or keep the default English system prompt. Open a completed meeting and select **Toplantıyı özetle**. Check the destination, pick a provider and edit the meeting-specific instruction.
3. **Özet oluştur** sends both instructions and the full timestamped transcript with speaker names to that provider. Longer inputs are summarized in sections and combined in a final pass, which can incur multiple requests. Its context limit, data handling and usage charges apply. Audio, tags and previous notes are excluded.
4. Review and edit the draft. **Toplantıya kaydet** stores one note in the local meeting record. Closing the preview discards the draft. Reopen **Toplantı notları** to read, replace or delete the saved note, even after removing a provider.

Under **Düşünme modu ve yanıt sınırları**, each provider has separate limits for Live Assistant (120 seconds, 2048 output tokens, model preset for new configurations) and minutes (300 seconds, 4096 output tokens, automatic reasoning). The connection test uses the live settings. Choose **Otomatik** to omit the reasoning parameter if the server does not support it. The refresh interval is independent of the request timeout.

### Rust LLM service

All four features use a Rust service built on `genai` with an explicit OpenAI Chat Completions endpoint. Saving a provider keeps API keys in Keychain. The interface sends the selected scope and displays progress and streamed text over Tauri channels. The Rust service owns tool definitions, argument validation, history filtering, tool execution, retries, deadlines and response handling.

- **Test model capabilities** sends synthetic requests for a native tool call, JSON schema and streaming. Retry attempts can add requests. No recordings or meeting content are used. Results are cached locally by endpoint and model. Retest after changing the server or chat template.
- **Model preset** initially disables reasoning for most local live chat models, selects low effort for o1/o3/o4 and GPT-OSS/GPT-5 families, and leaves summary reasoning to the provider. Existing explicit settings are preserved. Unsupported effort fields may be omitted on retry.
- Optional context size is a budgeting input. Automatic presets use 8,192 tokens for small local models, 16,384 for other custom endpoints and 65,536 for OpenAI. These are estimates, not measured limits. The service uses a conservative byte estimate and reserves output space. Set the actual model context window when known.
- Live analyses request structured JSON and update the panel after validation. Human-readable answers and summaries stream when supported. A malformed native tool call in ordinary text is never executed. Retrying never silently enables full transcript access.

### Optional Live Assistant (v0.4.0)

**Ayarlar → Canlı Asistan** sets the default provider, interval, opt-in automatic activation and editable English system prompt. Both the assistant and post-meeting notes have separate output language controls for Turkish and English. These settings affect generated text only.

- Enable **Canlı Asistan** before or during a meeting. You can supply an objective, planned duration and links to earlier meetings. Periodic analysis uses only selected snapshot excerpts and their titles and dates as historical context. Links without a snapshot are available for explicit archive questions.
- At 30, 60 or 120 second intervals the assistant sends newly finalized speech, short overlapping context and the previous analysis to the chosen provider. The first request can include all speech so far. No new speech means no automatic request. **Yalnızca manuel** disables periodic and end-of-meeting requests. **Şimdi güncelle**, closing summaries and chat are explicit requests. Providers may charge per token. An approximate token count is shown when usage is unavailable.
- Hiding the panel keeps analysis running. Pausing prevents new requests and excludes segments finalized during the pause. Already submitted requests cannot be recalled. Review generated suggestions against the transcript before acting on them.
- When recording ends, the last successful analysis is saved separately from the manual notes. If periodic analysis is active, keep the app open while any remaining speech is processed in the background. The assistant needs a chat model capable of returning JSON. Invalid updates leave the last usable snapshot intact. Live chat is temporary.
- Open **Asistan analizi** on a saved meeting to read or remove its snapshot. Deleting the meeting also deletes its snapshot. Existing recordings and notes are preserved on upgrade.

### Chat with a saved meeting

Open **Asistan analizi → Asistana sor** or **Toplantıya sor** on a finished recording. Select a provider, model and access mode in the panel. The assistant uses the live output language and generation settings. Sending a question shares meeting metadata, the saved analysis if present, and up to five recent exchanges for the same provider, endpoint, model and access settings. On meetings without an analysis you can opt into sharing saved notes.

- **Yerel sorgular** lets the model request keyword, time, speaker, surrounding lines, speaking statistics or topic timeline lookups. **JSON sorguları** supports models that can format these requests as JSON. The app executes up to four lookups per question within this meeting. Text results are limited to 12 lines per lookup and a shared character budget. No embedding service or audio upload is involved.
- **Yalnızca analiz** disables transcript access. **Tam transkript** includes the entire transcript with every confirmed question. Long transcripts may exceed the model context window. Rejected requests never switch to full text automatically.
- Click a cited timestamp to inspect the source. Source details include playback when audio exists. Answers are saved locally. Delete individual exchanges, clear the chat, or delete the meeting to remove its history. Copies added to notes are independent.

### Local search and archive chat

Choose **Arşivde ara ve sor** in the sidebar. **Anlamsal arama** runs on the device without a provider. It combines multilingual MiniLM embeddings, BM25 and phrase matches. Use UTC date, speaker and tag filters to narrow results. Click a transcript result to jump to the conversation.

The app indexes completed meetings in the local SQLite database. It covers titles, tags, speaker labels, transcripts, saved notes and assistant analyses. It skips chat messages, audio and voice profiles. Indexing pauses during capture. Use **Arşiv aramasından çıkar** on a meeting to exclude it. Excluding or deleting a meeting removes its index entries and archive turns referencing it. Removing audio alone keeps text searchable. Clearing and disabling the index preserves meetings and chat history. Clear chats separately in their respective views.

**Arşive sor** requires an OpenAI-compatible model that supports native tool calls. In live or saved meeting chat, open **Geçmiş toplantılara sor** for linked meetings or the full history. Review the provider and scope before enabling sharing. Each question can include the last three compatible exchanges, a bounded excerpt of the current analysis and up to twelve recent transcript lines. The model chooses search terms and may request matching excerpts, notes, analyses, speakers or metadata. Requests are limited to five model rounds, eight read-only calls, 20,000 bytes of tool evidence and three minutes. A provider can apply shorter timeouts. Inspect the source list to verify dates and decisions. Live sources open as excerpts to keep recording in view.

The build downloads the pinned [quantized multilingual MiniLM and tokenizer](apps/desktop/src-tauri/resources/memory/NOTICE) under Apache 2.0 and verifies their hashes. They add approximately 129 MiB before compression. No model download is required at runtime.

## Key Features

- 🔒 **Offline transcription.** Audio processing and speaker separation run locally. Optional notes, live assistance and chat send text to the selected LLM.
- ⚡ **Bundled Turkish and English speech recognition** with TinyASR for live and recorded audio.
- 👥 **Smart Speaker Diarization:** NVIDIA Nemotron 3 separates up to eight speakers in system audio. Your microphone has its own label. Names and merges are local to each meeting.
- 🔇 **Built-in speech detection.** TinyASR uses its bundled Silero VAD for both live and recorded audio. The desktop app passes audio directly to TinyASR without an additional volume gate.
- 🖥️ **System Audio Capture (macOS ScreenCaptureKit):** Record and transcribe remote participants from Zoom, Google Meet, Microsoft Teams, and Slack Huddles with zero virtual audio cables.
- 🎙️ **Live transcription with optional audio.** Choose an app, the microphone, or both. Start once with an optional title. Audio retention defaults to off. Enable it to keep a local 16 kHz WAV alongside live text and reprocess it later.
- 📂 **Meeting archive.** Find meetings by title, speaker name or phrase. Jump to matching lines and export Markdown, TXT, SRT or JSON. The desktop app saves meetings in `meetings.sqlite3` under its app data directory. Deleting a meeting removes its attached audio. Audio can also be deleted separately. Exports remain untouched.
- **Favorites, tags and playback.** Star a meeting or add comma-separated tags in its details. Combine these filters with transcript search. When a recording is available, click any timestamp to listen from that point. Playback reads four-second chunks from the local WAV.
- **Upgrade note.** Upgrades from v0.2.0 preserve the SQLite archive. Upgrades from v0.1.0 start with an empty archive and clear the old WebView meeting list. Export important transcripts before upgrading. Legacy WAV files are not imported or automatically purged.

---

## Monorepo Architecture

This repository is structured as a product-first monorepo consisting of the desktop application and its modular open-source developer libraries:

```
whisper-meeting-assistant/
├── apps/
│   └── desktop/                            # 🍏 Flagship macOS Desktop Application (Tauri v2 + React)
│
├── packages/
│   ├── tauri-plugin-whisper-core/          # 🦀 Rust Tauri v2 Plugin (published to crates.io)
│   └── tauri-plugin-whisper-react/         # 📦 React SDK & Hooks (published to npm)
│
├── .github/
│   └── workflows/
│       ├── ci.yml                          # Continuous Integration (tests & type checks)
│       └── release.yml                     # Unified release (DMG, Crates.io, NPM)
│
└── README.md
```

---

## For Developers

Want to add offline Whisper transcription and speaker diarization to your own Tauri v2 apps? You can use the standalone plugin and React SDK directly:

### 1. Tauri Plugin (`tauri-plugin-whisper-core`)

Add the Rust crate to your `src-tauri/Cargo.toml`:

```toml
[dependencies]
tauri-plugin-whisper-core = { version = "0.1", features = ["full", "metal"] }
```

Register in `src-tauri/src/lib.rs`:

```rust
tauri::Builder::default()
    .plugin(tauri_plugin_whisper_core::init())
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
```

Enable capability in `src-tauri/capabilities/default.json`:

```json
{
  "permissions": [
    "core:default",
    "whisper-core:default"
  ]
}
```

### 2. React SDK (`tauri-plugin-whisper-react`)

Install from npm:

```bash
npm install tauri-plugin-whisper-react @tauri-apps/api
```

Use in React components:

```tsx
import { useWhisper, useDiarization } from 'tauri-plugin-whisper-react';

export function MeetingRecorder() {
  const { isRunning, start, stop, segments, partialText } = useWhisper();
  const { load } = useDiarization();

  return (
    <div>
      <button onClick={() => (isRunning ? stop() : load().then(() => start()))}>
        {isRunning ? 'Stop' : 'Start'}
      </button>
      <p>{partialText}</p>
      {segments.map((s, idx) => (
        <div key={idx}>[{s.speaker_id}]: {s.text}</div>
      ))}
    </div>
  );
}
```

---

## Local Development & Building

### Prerequisites

- **macOS** 15.0+ (Apple Silicon recommended)
- **Xcode Command Line Tools:** `xcode-select --install`
- **Rust:** `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
- **Node.js:** v20+

### Setup & Run

```bash
# 1. Clone repository
git clone https://github.com/bishoku/whisper-meeting-assistant.git
cd whisper-meeting-assistant

# 2. Install workspace dependencies
npm install

# 3. Build SDK
npm run build:sdk

# 4. Run Desktop App in development mode
npm run dev
```

### TinyASR in the desktop app

The desktop app uses the selected bundled Turkish or English TinyASR model. Nemotron 3 is bundled and enabled by default. Both models load directly from the application resources. TinyASR streams provisional words using independent microphone and system audio sessions, finalizes them at pauses and accepts an optional comma-separated list of names and terms. Saving settings reloads the models and keeps the terms locally for the next session. The first pass uses greedy decoding. The full-context pass uses beam search.

Tauri dev and build run `npm run prepare:models` in `apps/desktop`. The first run downloads the pinned Turkish/Azeri and English/Russian/Ukrainian language packs and internal Silero VAD from [Telegram](https://huggingface.co/TelegramMessenger/TinyASR) using curl, verifies SHA-256 and caches both under `src-tauri/resources/tinyasr`. These files are bundled in the app and ignored by Git. The desktop integration selects Turkish or English. The same build step prepares the Fast32 Core ML model and silence embedding in `src-tauri/resources/nemotron`. The standalone plugin and React SDK retain their existing backend selection.

To test a local speech sample, run from the repository root with a 16 kHz mono signed 16-bit PCM WAV. Optionally set `ASR_TEST_TERMS` for terminology bias. The test prints recognized text.

```bash
npm run --prefix apps/desktop prepare:models
ASR_TEST_WAV=/absolute/path/sample.wav cargo test --release -p whisper-meeting-assistant --lib transcribe_turkish_recording -- --ignored --nocapture
```

### Desktop audio and permissions

For a stable local macOS installation, sign successive builds with the same Apple Development identity and bundle ID, and launch the copy in Applications. Under **Ses Kaynağı & Uygulamalar**, the status line distinguishes the running-app list from ScreenCaptureKit authorization. **Sistem Ayarları’nı Aç** opens Screen & System Audio Recording. Restart the app after changing access.

New dual-source recordings use 16 kHz stereo PCM. The left track is the microphone and the right track is the selected app. Keep the `recording_dual_` filename prefix when reprocessing those files. Ordinary stereo imports are downmixed. Offline speaker separation runs on the remote track and microphone speech is labeled **Sen**. The original mono recordings remain readable.

### Publishing a macOS release

The macOS job in [release.yml](.github/workflows/release.yml) builds an arm64 app on an Apple Silicon runner, verifies the packaged model files and loads TinyASR, Nemotron 3, WeSpeaker and MiniLM from the bundle before signing. Commit the desktop sources, model preparation scripts, vendored TinyASR sources and model notices. Keep the model binaries out of Git.

Set these GitHub Actions secrets in the release repository. Do not commit signing material.

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 of a password-protected Developer ID Application P12 including the private key |
| `APPLE_CERTIFICATE_PASSWORD` | P12 export password |
| `APPLE_API_KEY` | App Store Connect team API key ID |
| `APPLE_API_ISSUER` | App Store Connect issuer ID |
| `APPLE_API_KEY_BASE64` | Base64 of the matching private P8 file |

The macOS job stops before GitHub publication if signing, Apple notarization, stapling or Gatekeeper assessment fails. Publishing the SDKs to npm and crates.io requires manually selecting the publish_sdks option. Version tags publish only the macOS release. Before distributing a public build, test the downloaded DMG on a clean Mac with no model cache and verify both permissions, app-only capture, microphone capture and combined capture.

### Run Tests

```bash
# Run plugin tests (Whisper, VAD, Diarization, Merger)
npm run test:plugin
```

---

## License

This project is open-source under the [MIT License](LICENSE).

The desktop app includes the [TinyASR runtime](vendor/tinyasr/LICENSE) and language model under Apache-2.0 and [Silero VAD](apps/desktop/src-tauri/resources/tinyasr/SILERO-LICENSE.txt) under MIT. See [pinned source revisions](apps/desktop/src-tauri/resources/tinyasr/NOTICE.txt).


### Speaker separation

The macOS app bundles [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) using the [Fast32 FP16 v2 Core ML conversion](https://huggingface.co/FluidInference/nemotron-3-diarization-coreml/tree/25a90f97f254428d4b30374b76af9c74fdee8327) and a local subset of FluidAudio. See the [model license](apps/desktop/src-tauri/resources/nemotron/LICENSE) and [notice](apps/desktop/src-tauri/resources/nemotron/NOTICE). Core ML selects the compute device. The app assigns one dominant speaker per 10 ms frame. Provisional text stays visible while speaker labels catch up. Stopping a recording flushes the remaining frames. Each meeting starts with fresh speaker slots.

WeSpeaker uses ONNX Runtime with Core ML on macOS (CPU and GPU), caches the compiled model locally and falls back to CPU if initialization or inference fails. TinyASR and MiniLM run on CPU. The standalone Rust plugin retains Sortformer support.


### Voice recognition model

The desktop app includes the [WeSpeaker VoxCeleb ResNet34 ONNX model](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34/tree/ff1ac5bca8ef11e90662b879aa923979e0bd277b) under Apache-2.0. The build checks the pinned weights and bundles the license and notice. Inference runs on demand using the existing ONNX Runtime. The app compares 256-dimensional speaker representations locally and skips ambiguous matches.
