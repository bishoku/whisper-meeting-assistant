# Whisper Meeting Assistant

<p align="center">
  <strong>Private, 100% Offline AI Meeting Transcription & Speaker Diarization for macOS</strong>
  <br />
  <em>Powered by TinyASR, Sortformer Diarization, and Tauri v2</em>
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

The app includes the Turkish TinyASR model, internal VAD and Sortformer. Transcription requires no separate model download, login, API key or developer tools.

### Optional meeting notes

1. Open **Ayarlar → Toplantı notları → Sağlayıcı ekle**. Choose OpenAI with an API key and model ID, or an OpenAI-compatible Chat Completions server. Use an HTTPS API base such as `https://llm.example.org/v1` or a loopback URL such as `http://localhost:11434/v1`. Authentication is optional for custom servers. Keys are stored in macOS Keychain. To change a server address, add a new provider. **Modelleri getir** queries `GET /models` under the API base. Choose a chat model or use **Elle gir** even if the list is available. **Bağlantıyı test et** sends a short, potentially billable Chat Completions request without meeting data. Neither action saves credentials.
2. Save a shared system instruction or keep the Turkish default. Open a completed meeting and select **Toplantıyı özetle**. Check the destination, pick a provider and edit the meeting-specific instruction.
3. **Özet oluştur** sends both instructions and the full timestamped transcript with speaker names to that provider in one request. Its context limit, data handling and usage charges apply. Audio, tags and previous notes are excluded.
4. Review and edit the draft. **Toplantıya kaydet** stores one note in the local meeting record. Closing the preview discards the draft. Reopen **Toplantı notları** to read, replace or delete the saved note, even after removing a provider.

## Key Features

- 🔒 **Offline transcription.** Audio processing and speaker separation run locally. Only explicit requests for optional meeting notes send transcript text to your selected LLM.
- ⚡ **Bundled Turkish speech recognition** with TinyASR for live and recorded audio.
- 👥 **Smart Speaker Diarization:** NVIDIA Streaming Sortformer 4spk v2.1 separates up to four speakers in the system audio. Names and merges are local to each meeting.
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

The desktop app uses only the bundled Turkish TinyASR model. Sortformer is bundled and enabled by default. Both models load directly from the application resources. TinyASR streams provisional words using independent microphone and system audio sessions, finalizes them at pauses and accepts an optional comma-separated list of names and terms. Saving settings reloads the models and keeps the terms locally for the next session. The first pass uses greedy decoding. The full-context pass uses beam search.

Tauri dev and build run `npm run prepare:models` in `apps/desktop`. The first run downloads the pinned Turkish/Azeri language pack and internal Silero VAD from [Telegram](https://huggingface.co/TelegramMessenger/TinyASR) using curl, verifies SHA-256 and caches both under `src-tauri/resources/tinyasr`. These files are bundled in the app and ignored by Git. The desktop integration selects Turkish. The same build step prepares the two Sortformer graphs in `src-tauri/resources/sortformer`. The standalone plugin and React SDK retain their existing backend selection.

To test a local speech sample, run from the repository root with a 16 kHz mono signed 16-bit PCM WAV. Optionally set `ASR_TEST_TERMS` for terminology bias. The test prints recognized text.

```bash
npm run --prefix apps/desktop prepare:models
ASR_TEST_WAV=/absolute/path/sample.wav cargo test --release -p whisper-meeting-assistant --lib transcribe_turkish_recording -- --ignored --nocapture
```

### Desktop audio and permissions

For a stable local macOS installation, sign successive builds with the same Apple Development identity and bundle ID, and launch the copy in Applications. Under **Ses Kaynağı & Uygulamalar**, the status line distinguishes the running-app list from ScreenCaptureKit authorization. **Sistem Ayarları’nı Aç** opens Screen & System Audio Recording. Restart the app after changing access.

New dual-source recordings use 16 kHz stereo PCM. The left track is the microphone and the right track is the selected app. Keep the `recording_dual_` filename prefix when reprocessing those files. Ordinary stereo imports are downmixed. Offline speaker separation runs on the remote track and microphone speech is labeled **Sen**. The original mono recordings remain readable.

### Publishing a macOS release

The macOS job in [release.yml](.github/workflows/release.yml) builds an arm64 app on an Apple Silicon runner, checks all four packaged model files and loads both engines from the bundle before signing. Commit the desktop sources, model preparation scripts, vendored TinyASR sources and model notices. Keep the model binaries out of Git.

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

The desktop build packages the [two ONNX graphs](https://huggingface.co/ardaminsin/diar_streaming_sortformer_4spk-v2.1-onnx/tree/a274d1d4033c58f9ba508a4189ecc79995a8d55d) of [NVIDIA Streaming Sortformer](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2.1). The graphs total about 492 MB and are verified with SHA-256. Their [license](apps/desktop/src-tauri/resources/sortformer/LICENSE) and [NOTICE](apps/desktop/src-tauri/resources/sortformer/NOTICE) ship in the app. Inference runs locally on CPU. The app assigns one dominant speaker per 80 ms frame. The microphone in dual-source recordings is labeled separately. Live audio uses a bounded history and each offline file starts with empty state. No voice profiles are stored.
