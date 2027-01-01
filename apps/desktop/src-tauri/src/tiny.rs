use flate2::read::GzDecoder;
use std::sync::Arc;
use std::{fs::File, io::Read, path::Path};
use tauri::{Manager, State};
use tauri_plugin_whisper_core::{
    AsrBackend, DecodingStrategy, Result, SegmentCallback, TranscriptSegment, TranscriptWord,
    WhisperError, WhisperPluginState,
};
use tauri_plugin_whisper_core::{LiveDecoder, LiveModel, StreamEvent};

#[derive(Clone, Default)]
pub(crate) struct TinyBackend {
    models: Option<Arc<tinyasr::Models>>,
    terms: Vec<String>,
    english: bool,
}

impl TinyBackend {
    fn language(&self) -> &'static str {
        if self.english {
            "en"
        } else {
            "tr"
        }
    }

    fn with_terms(input: &str) -> Result<Self> {
        if input.chars().count() > 500 {
            return Err(WhisperError::ModelLoadFailed(
                "Terim listesi 500 karakteri aşamaz.".into(),
            ));
        }
        let mut terms = Vec::new();
        for term in input
            .split([',', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !terms.iter().any(|t| t == term) {
                terms.push(term.to_owned());
            }
        }
        Ok(Self {
            models: None,
            terms,
            english: false,
        })
    }
}

fn unpack(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| GzDecoder::new(file).read_to_end(&mut bytes))
        .map_err(|e| WhisperError::ModelLoadFailed(format!("{}: {e}", path.display())))?;
    Ok(bytes)
}

impl AsrBackend for TinyBackend {
    fn live_model(&self) -> Option<Box<dyn LiveModel>> {
        self.models.as_ref()?;
        Some(Box::new(self.clone()))
    }

    fn name(&self) -> &str {
        "tinyasr"
    }

    fn load(&mut self, dir: &Path, _: bool) -> Result<()> {
        let mut models = tinyasr::Models::load(tinyasr::Files {
            asr: &unpack(&dir.join(if self.english {
                "en-ru-uk.tzf.gz"
            } else {
                "tr-az.tzf.gz"
            }))?,
            vad: &unpack(&dir.join("silero_vad.onnx.gz"))?,
        })
        .map_err(|e| WhisperError::ModelLoadFailed(e.into()))?;
        models.set_threads(4);
        self.models = Some(Arc::new(models));
        Ok(())
    }

    fn transcribe_advanced(
        &mut self,
        pcm: &[f32],
        language: Option<&str>,
        strategy: DecodingStrategy,
        _: Option<SegmentCallback>,
    ) -> Result<Vec<TranscriptSegment>> {
        let models = self.models.as_ref().ok_or(WhisperError::ModelNotLoaded)?;
        let beam = match strategy {
            DecodingStrategy::Greedy if !self.terms.is_empty() => 3,
            DecodingStrategy::Greedy => 1,
            DecodingStrategy::BeamSearch { beam_size } => beam_size.max(1),
        };
        let lang = language.unwrap_or(self.language());
        let mut decoder = tinyasr::Transcription::new(models, lang, beam)
            .map_err(WhisperError::InferenceFailed)?;
        if !self.terms.is_empty() {
            let phrases: Vec<_> = self.terms.iter().map(String::as_str).collect();
            decoder.set_context_phrases(&phrases, tinyasr::DEFAULT_CONTEXT_SCORE);
        }
        decoder.push(pcm);
        decoder.finish();
        Ok(decoder.filter_map(|piece| segment(piece, lang)).collect())
    }
}

fn segment(piece: Vec<tinyasr::Word>, lang: &str) -> Option<TranscriptSegment> {
    let mut text = String::new();
    let mut words = Vec::new();
    for word in piece {
        let mut token = word.text;
        if !text.is_empty() && !word.join {
            token.insert(0, ' ');
        }
        text.push_str(&token);
        words.push(TranscriptWord {
            text: token,
            start_ms: (word.start * 1000.).round() as i64,
            end_ms: (word.end * 1000.).round() as i64,
        });
    }
    if let (Some(first), Some(last)) = (words.first(), words.last()) {
        return Some(TranscriptSegment {
            text,
            start_ms: first.start_ms,
            end_ms: last.end_ms,
            words,
            language: Some(lang.into()),
        });
    }
    None
}

impl LiveModel for TinyBackend {
    fn decoder(&self) -> Result<Box<dyn LiveDecoder + '_>> {
        let models = self.models.as_ref().ok_or(WhisperError::ModelNotLoaded)?;
        let start = std::time::Instant::now();
        let options = tinyasr::Options {
            beam: 3,
            clock: Some(Box::new(move || start.elapsed().as_secs_f64())),
            ..Default::default()
        };
        let mut session = tinyasr::Session::new(models, self.language(), options)
            .map_err(WhisperError::InferenceFailed)?;
        if !self.terms.is_empty() {
            let phrases: Vec<_> = self.terms.iter().map(String::as_str).collect();
            session.set_context_phrases(&phrases, tinyasr::DEFAULT_CONTEXT_SCORE);
        }
        Ok(Box::new(TinyLive(session, self.language())))
    }
}

struct TinyLive<'a>(tinyasr::Session<'a>, &'static str);

fn events(raw: Vec<tinyasr::Event>, lang: &str) -> Vec<StreamEvent> {
    raw.into_iter()
        .filter_map(|event| match event {
            tinyasr::Event::Partial { mut open, tail } => {
                open.extend(tail);
                Some(StreamEvent::Partial(
                    segment(open, lang).map(|s| s.text).unwrap_or_default(),
                ))
            }
            tinyasr::Event::Commit(words) => segment(words, lang).map(StreamEvent::Commit),
            // No paragraph model is loaded, so the engine never rewrites old text.
            tinyasr::Event::Eou { .. } | tinyasr::Event::Replace(_) => None,
        })
        .collect()
}
impl LiveDecoder for TinyLive<'_> {
    fn push(&mut self, pcm: &[f32]) -> Vec<StreamEvent> {
        events(self.0.push(pcm), self.1)
    }
    fn finish(&mut self) -> Vec<StreamEvent> {
        events(self.0.finish(), self.1)
    }
}

pub(crate) fn bundled_models(
    dir: &Path,
    terms: &str,
    enabled: Option<bool>,
    language: String,
) -> Result<(
    TinyBackend,
    Option<tauri_plugin_whisper_core::diarization::pipeline::DiarizationPipeline>,
)> {
    let mut model = TinyBackend::with_terms(terms)?;
    model.english = match language.as_str() {
        "tr" => false,
        "en" => true,
        _ => return Err(WhisperError::ModelLoadFailed("Unsupported language".into())),
    };
    model.load(&dir.join("tinyasr"), false)?;
    let pipeline = enabled
        .unwrap_or(false)
        .then(|| {
            #[cfg(target_os = "macos")]
            {
                crate::nemotron::load(&dir.join("nemotron"))
            }
            #[cfg(not(target_os = "macos"))]
            {
                use tauri_plugin_whisper_core::diarization::pipeline::DiarizationPipeline;
                DiarizationPipeline::new(&dir.join("sortformer"))
            }
        })
        .transpose()?;
    Ok((model, pipeline))
}

#[tauri::command]
pub async fn load_meeting_models(
    enabled: Option<bool>,
    language: String,
    app: tauri::AppHandle,
    terms: String,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| WhisperError::ModelLoadFailed(e.to_string()))?
        .join("resources");
    let (model, pipeline) = tauri::async_runtime::spawn_blocking(move || {
        bundled_models(&dir, &terms, enabled, language)
    })
    .await
    .map_err(|e| WhisperError::ModelLoadFailed(e.to_string()))??;
    let stream = state.stream.lock().unwrap();
    if stream.is_some() {
        return Err(WhisperError::StreamAlreadyActive);
    }
    *state.backend.lock().unwrap() = Some(Box::new(model));
    // A language-only switch reuses the existing diarization pipeline.
    if enabled.is_some() {
        *state.diarization.lock().unwrap() = pipeline;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore = "requires PACKAGED_RESOURCES pointing inside the built app"]
    fn offline_first_launch() {
        let root = std::env::var("PACKAGED_RESOURCES").unwrap();
        let (backend, pipeline) =
            bundled_models(Path::new(&root), "", Some(true), "tr".into()).unwrap();
        assert!(backend.live_model().is_some());
        assert!(pipeline.is_some());
        let (english, _) = bundled_models(Path::new(&root), "", None, "en".into()).unwrap();
        assert!(english.decoder().is_ok());
    }

    #[test]
    fn terms_are_optional_and_deduplicated() {
        assert!(TinyBackend::with_terms(" , ").unwrap().terms.is_empty());
        assert_eq!(
            TinyBackend::with_terms("Docker, PostgreSQL\nDocker")
                .unwrap()
                .terms,
            ["Docker", "PostgreSQL"]
        );
        assert!(TinyBackend::with_terms(&"a".repeat(501)).is_err());
    }

    #[test]
    #[ignore = "requires a 16 kHz mono speech sample"]
    fn live_channels_are_independent() {
        let mut backend = TinyBackend::default();
        backend.load(Path::new("resources/tinyasr"), false).unwrap();
        let model = backend.live_model().unwrap();
        let mut mic = model.decoder().unwrap();
        let mut sys = model.decoder().unwrap();
        let mut wav = hound::WavReader::open(std::env::var("ASR_TEST_WAV").unwrap()).unwrap();
        let pcm: Vec<_> = wav
            .samples::<i16>()
            .map(|x| x.unwrap() as f32 / 32768.)
            .collect();
        let mut seen = Vec::new();
        for chunk in pcm.chunks(320) {
            seen.extend(mic.push(chunk));
            assert!(!sys
                .push(&vec![0.; chunk.len()])
                .iter()
                .any(|e| matches!(e, StreamEvent::Commit(_))));
        }
        assert!(seen
            .iter()
            .any(|e| matches!(e,StreamEvent::Partial(t) if !t.is_empty())));
        seen.extend(mic.finish());
        assert!(!sys
            .finish()
            .iter()
            .any(|e| matches!(e, StreamEvent::Commit(_))));
        let parts: Vec<_> = seen
            .into_iter()
            .filter_map(|e| {
                if let StreamEvent::Commit(s) = e {
                    Some(s.text)
                } else {
                    None
                }
            })
            .collect();
        println!("Live: {}", parts.join(" "));
        assert!(!parts.is_empty());
    }

    #[test]
    #[ignore = "requires a 16 kHz mono signed 16-bit WAV in ASR_TEST_WAV"]
    fn transcribe_turkish_recording() {
        let mut wav = hound::WavReader::open(std::env::var("ASR_TEST_WAV").unwrap()).unwrap();
        assert_eq!(
            (
                wav.spec().sample_rate,
                wav.spec().channels,
                wav.spec().bits_per_sample
            ),
            (16000, 1, 16)
        );
        let pcm: Vec<_> = wav
            .samples::<i16>()
            .map(|v| v.unwrap() as f32 / 32768.)
            .collect();
        let mut model =
            TinyBackend::with_terms(&std::env::var("ASR_TEST_TERMS").unwrap_or_default()).unwrap();
        model.load(Path::new("resources/tinyasr"), false).unwrap();
        for strategy in [
            DecodingStrategy::Greedy,
            DecodingStrategy::BeamSearch { beam_size: 3 },
        ] {
            let clock = Instant::now();
            let segs = model
                .transcribe_advanced(&pcm, Some("tr"), strategy, None)
                .unwrap();
            println!(
                "{} {:?} {:?} {}",
                model.name(),
                strategy,
                clock.elapsed(),
                segs.iter()
                    .map(|s| s.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            assert!(!segs.is_empty());
            for s in segs {
                assert!(!s.words.is_empty());
                assert_eq!(
                    s.words.iter().map(|w| w.text.as_str()).collect::<String>(),
                    s.text
                );
                assert!(
                    s.start_ms >= 0
                        && s.end_ms >= s.start_ms
                        && s.end_ms <= pcm.len() as i64 / 16 + 100
                );
            }
        }
    }

    #[test]
    #[ignore = "requires ASR_TEST_EN_WAV (16 kHz mono English speech with the word meeting)"]
    fn english_meeting() {
        let mut model = TinyBackend {
            english: true,
            ..Default::default()
        };
        model.load(Path::new("resources/tinyasr"), false).unwrap();
        let mut wav = hound::WavReader::open(std::env::var("ASR_TEST_EN_WAV").unwrap()).unwrap();
        let pcm: Vec<_> = wav
            .samples::<i16>()
            .map(|v| v.unwrap() as f32 / 32768.)
            .collect();
        let offline = model
            .transcribe_advanced(
                &pcm,
                Some("en"),
                DecodingStrategy::BeamSearch { beam_size: 3 },
                None,
            )
            .unwrap();
        let mut live = model.decoder().unwrap();
        let events = pcm
            .chunks(320)
            .flat_map(|chunk| live.push(chunk))
            .collect::<Vec<_>>();
        let commits = events
            .into_iter()
            .chain(live.finish())
            .filter_map(|e| {
                if let StreamEvent::Commit(s) = e {
                    Some(s)
                } else {
                    None
                }
            })
            .collect();
        for result in [offline, commits] {
            assert!(result.iter().all(|s| s.language.as_deref() == Some("en")));
            let text = result
                .iter()
                .map(|s| s.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            println!("{text}");
            assert!(text.to_lowercase().contains("meeting"));
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
#[ignore = "Requires PACKAGED_RESOURCES and the English eight-speaker demo PCM16"]
fn long_meeting_benchmark() {
    use std::time::Instant;
    let data = std::fs::read(std::env::var("NEMOTRON_TEST_PCM").unwrap()).unwrap();
    let pcm: Vec<_> = data
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.)
        .collect();
    assert!(!pcm.is_empty());
    let (backend, pipe) = bundled_models(
        Path::new(&std::env::var("PACKAGED_RESOURCES").unwrap()),
        "",
        Some(true),
        "en".into(),
    )
    .unwrap();
    let mut pipe = pipe.unwrap();
    let mut sys = backend.decoder().unwrap();
    let mut mic = backend.decoder().unwrap();
    let mut latencies = Vec::new();
    let mut commits = 0;
    let mut slots = [0usize; 8];
    let mut done = 0;
    let begin = Instant::now();
    let mut previous = begin;
    let mut buf = [0.; 1600];
    let mut input = pcm.iter().copied().cycle();
    for tick in 1..=72000 {
        for sample in &mut buf {
            *sample = input.next().unwrap();
        }
        let start = Instant::now();
        for event in sys.push(&buf).into_iter().chain(mic.push(&[0.; 1600])) {
            if matches!(event, StreamEvent::Commit(_)) {
                commits += 1;
            }
        }
        let end = pipe.feed(&buf, false).unwrap().unwrap();
        if end > done {
            for t in pipe.interval(done, end).unwrap() {
                slots[t.speaker_id] += 1;
            }
            done = end;
        }
        latencies.push(start.elapsed().as_micros());
        if tick % 18000 == 0 {
            latencies.sort_unstable();
            println!("elapsed_min={} wall_s={:.3} p95_us={} p99_us={} max_us={} over_100ms={} commits={} slots={}",tick/600,previous.elapsed().as_secs_f64(),latencies[17100],latencies[17820],latencies[17999],latencies.iter().filter(|&&v|v>100000).count(),commits,slots.iter().filter(|&&n|n>0).count());
            latencies.clear();
            previous = Instant::now();
        }
    }
    let tail = Instant::now();
    let events = sys.finish().len() + mic.finish().len();
    let end = pipe.feed(&[], true).unwrap().unwrap();
    println!(
        "tail_ms={} final_events={} end_ms={} total_s={:.3}",
        tail.elapsed().as_millis(),
        events,
        end,
        begin.elapsed().as_secs_f64()
    );
    assert_eq!(end, 7_200_000);
    assert!(commits > 0);
}
