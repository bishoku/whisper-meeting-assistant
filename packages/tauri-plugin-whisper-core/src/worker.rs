//! Dual-channel live transcription and recording.
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use log::{error, info};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::asr_backend::{AsrBackend, LiveDecoder, StreamEvent, TranscriptSegment};
use crate::state::{
    AudioChannel, AudioContext, AudioMessage, DiarizedResultPayload, DiarizedSegmentPayload,
    FinalResultPayload, SegmentPayload,
};
use std::collections::VecDeque;

const RECV_TIMEOUT: Duration = Duration::from_millis(50);

pub fn run_worker<R: Runtime>(
    receiver: Receiver<AudioMessage>,
    backend: Arc<Mutex<Option<Box<dyn AsrBackend>>>>,
    app_handle: AppHandle<R>,
    audio_context: Option<AudioContext>,
    #[cfg(feature = "diarization")] diarization: Arc<
        Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
    >,
    #[cfg(feature = "vad")]
    vad_model_path: Option<String>,
    recording: Arc<Mutex<Option<crate::state::RecordingSession>>>,
) {
    #[cfg(feature = "vad")]
    let latency_profile = match audio_context
        .as_ref()
        .and_then(|c| c.latency_mode.as_deref())
    {
        Some("low_latency") => crate::vad::LatencyProfile::LowLatency,
        _ => crate::vad::LatencyProfile::Balanced,
    };
    let is_record_only = audio_context
        .as_ref()
        .and_then(|c| c.record_only)
        .unwrap_or(false);
    info!("stt worker: starting (record_only={is_record_only})");

    let live = if is_record_only {
        None
    } else {
        backend
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|b| b.live_model())
    };
    let mut native = live.as_ref().and_then(|model| {
        let channels = [
            ChannelStream::new(model.decoder().ok()?),
            ChannelStream::new(model.decoder().ok()?),
        ];
        Some(channels)
    });
    // Native streaming decoders receive every sample and own their speech detection.
    #[cfg(feature = "vad")]
    let [mut proc_mic, mut proc_sys] = std::array::from_fn(|_| {
        let model = vad_model_path.as_ref()
            .filter(|_| live.is_none() && !is_record_only)
            .and_then(|p| crate::vad::SileroVad::new(p).ok());
        crate::vad::VadStreamProcessor::with_profile(model, latency_profile)
    });
    #[cfg(not(feature = "vad"))]
    let [mut proc_mic, mut proc_sys] = std::array::from_fn(|_| {
        let seconds = match audio_context.as_ref().and_then(|ctx| ctx.latency_mode.as_deref()) {
            Some("low_latency") => 3,
            _ => 5,
        };
        RawChunks { samples: Vec::new(), limit: seconds * 16_000 }
    });

    let stream_start = Instant::now();

    let mut ends = [0i64; 2];
    loop {
        let (data, channel, end) = match receiver.recv_timeout(RECV_TIMEOUT) {
            Ok(AudioMessage::Captured { data, channel, end }) => (data, channel, end),
            Ok(AudioMessage::Chunk { data, channel }) => (data, channel, Instant::now()),
            Ok(AudioMessage::Stop) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
        };
        let mut timeline_end = end.saturating_duration_since(stream_start).as_millis() as i64;
        if let Some(session) = recording.lock().unwrap().as_mut() {
            // Mono WAV concatenates incoming samples. Stereo uses the recorder clock.
            timeline_end = if session.stereo.is_some() {
                end.saturating_duration_since(session.started_at).as_millis() as i64
            } else {
                ((session.sample_count + data.len() as u64) / 16) as i64
            };
            if session.write_error.is_none() {
                if let Err(e) = session.write_audio(channel, &data, end) {
                    session.write_error = Some(e.to_string());
                    let _ = app_handle.emit("capture-failed", "Disk");
                }
            }
        }
        if is_record_only {
            continue;
        }
        let index = usize::from(channel == AudioChannel::System);
        ends[index] = timeline_end;
        if let Some(streams) = native.as_mut() {
            streams[index].process(
                Some(&data),
                ends[index],
                channel,
                &app_handle,
                #[cfg(feature = "diarization")]
                &diarization,
            );
            continue;
        }
        let utterances = match channel {
            AudioChannel::Mic => proc_mic.process_samples(&data),
            AudioChannel::System => proc_sys.process_samples(&data),
        };

        for utterance in utterances {
            process_utterance(
                &backend,
                &utterance,
                channel,
                &app_handle,
                &audio_context,
                ends[index],
                #[cfg(feature = "diarization")]
                &diarization,
            );
        }
    }
    if let Some(streams) = native.as_mut() {
        for (i, channel) in [AudioChannel::Mic, AudioChannel::System]
            .into_iter()
            .enumerate()
        {
            streams[i].process(
                None,
                ends[i],
                channel,
                &app_handle,
                #[cfg(feature = "diarization")]
                &diarization,
            );
        }
    } else if !is_record_only {
        if let Some(utterance) = proc_mic.flush() {
            process_utterance(
                &backend,
                &utterance,
                AudioChannel::Mic,
                &app_handle,
                &audio_context,
                ends[0],
                #[cfg(feature = "diarization")]
                &diarization,
            );
        }
        if let Some(utterance) = proc_sys.flush() {
            process_utterance(
                &backend,
                &utterance,
                AudioChannel::System,
                &app_handle,
                &audio_context,
                ends[1],
                #[cfg(feature = "diarization")]
                &diarization,
            );
        }
    }

    let _ = app_handle.emit("whisper-core-stream-stopped", ());
    info!("stt worker: stopped");
}

fn process_utterance<R: Runtime>(
    backend: &Arc<Mutex<Option<Box<dyn AsrBackend>>>>,
    samples: &[f32],
    channel: AudioChannel,
    app_handle: &AppHandle<R>,
    audio_context: &Option<AudioContext>,
    end_ms: i64,
    #[cfg(feature = "diarization")] diarization: &Arc<
        Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
    >,
) {
    let start = Instant::now();
    let language = audio_context
        .as_ref()
        .and_then(|ctx| ctx.language.as_deref());

    let handle_clone = app_handle.clone();
    let partial_cb = std::sync::Arc::new(move |partial: crate::state::PartialResultPayload| {
        let _ = handle_clone.emit("whisper-core-partial-result", &partial);
    });

    // Run transcription on the speech utterance using fast Greedy decoding + live partial callback
    let segments = {
        let mut guard = backend.lock().expect("backend mutex poisoned");
        let b = match guard.as_mut() {
            Some(b) => b,
            None => {
                error!("stt worker: no backend loaded");
                return;
            }
        };
        match b.transcribe_advanced(
            samples,
            language,
            crate::asr_backend::DecodingStrategy::Greedy,
            Some(partial_cb),
        ) {
            Ok(segs) => segs,
            Err(e) => {
                error!("stt worker: inference failed: {e}");
                return;
            }
        }
    };

    if segments.is_empty() {
        return;
    }

    let base_start_ms = (end_ms - (samples.len() / 16) as i64).max(0);
    emit_segments(
        segments,
        samples,
        base_start_ms,
        channel,
        app_handle,
        start,
        #[cfg(feature = "diarization")]
        None,
        #[cfg(feature = "diarization")]
        diarization,
    );
}

fn emit_segments<R: Runtime>(
    segments: Vec<TranscriptSegment>,
    samples: &[f32],
    base_start_ms: i64,
    channel: AudioChannel,
    app_handle: &AppHandle<R>,
    start: Instant,
    #[cfg(feature = "diarization")] decoder_start: Option<i64>,
    #[cfg(feature = "diarization")] diarization: &Arc<
        Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
    >,
) {
    #[cfg(not(feature = "diarization"))]
    let _ = samples;
    let final_segments: Vec<SegmentPayload> = segments
        .iter()
        .map(|s| SegmentPayload {
            text: s.text.trim().to_string(),
            start_ms: base_start_ms + s.start_ms,
            end_ms: base_start_ms + s.end_ms,
        })
        .filter(|s| !s.text.is_empty())
        .collect();

    if final_segments.is_empty() {
        return;
    }

    let elapsed = start.elapsed().as_millis() as u64;

    // Emit standard final result
    let _ = app_handle.emit(
        "whisper-core-final-result",
        &FinalResultPayload {
            segments: final_segments.clone(),
            processing_time_ms: elapsed,
        },
    );

    // Speaker attribution:
    // If Mic: speaker is 100% "Sen" (You) without running diarization
    // If System: use speaker timeline if loaded, else "Katılımcı"
    let mut diarized_segments = Vec::new();

    match channel {
        AudioChannel::Mic => {
            for seg in &final_segments {
                diarized_segments.push(DiarizedSegmentPayload {
                    speaker_id: "Sen".to_string(),
                    text: seg.text.clone(),
                    start_ms: seg.start_ms,
                    end_ms: seg.end_ms,
                    channel,
                });
            }
        }
        AudioChannel::System => {
            #[cfg(feature = "diarization")]
            {
                let mut diar_guard = diarization.lock().expect("diarization mutex poisoned");
                if let Some(pipeline) = diar_guard.as_mut() {
                    let speakers = decoder_start
                        .and_then(|from| pipeline.interval(from, from + samples.len().div_ceil(16) as i64))
                        .map(Ok)
                        .unwrap_or_else(|| pipeline.diarize(samples));
                    if let Ok(spk_segs) = speakers.map_err(|e| log::warn!("Diarization: {e}")) {
                        let merged = crate::diarization::merger::merge(&segments, &spk_segs);
                        let tap = app_handle.try_state::<crate::state::SpeakerTap>();
                        for m in merged {
                            if let Some(ref consumer) = tap {
                                let from = (m.start_ms.max(0) as usize).saturating_mul(16);
                                let to = (m.end_ms.max(0) as usize).saturating_mul(16).min(samples.len());
                                if let Some(pcm) = samples.get(from..to) {
                                    (consumer.0)(&m.speaker_id, pcm);
                                }
                            }
                            diarized_segments.push(DiarizedSegmentPayload {
                                speaker_id: m.speaker_id,
                                text: m.text.trim().to_string(),
                                start_ms: base_start_ms + m.start_ms,
                                end_ms: base_start_ms + m.end_ms,
                                channel,
                            });
                        }
                    }
                }
            }

            if diarized_segments.is_empty() {
                for seg in &final_segments {
                    diarized_segments.push(DiarizedSegmentPayload {
                        speaker_id: "Katılımcı".to_string(),
                        text: seg.text.clone(),
                        start_ms: seg.start_ms,
                        end_ms: seg.end_ms,
                        channel,
                    });
                }
            }
        }
    }

    let num_speakers = diarized_segments
        .iter()
        .map(|s| &s.speaker_id)
        .collect::<std::collections::HashSet<_>>()
        .len();

    let d_payload = DiarizedResultPayload {
        segments: diarized_segments,
        processing_time_ms: elapsed,
        num_speakers,
    };
    let _ = app_handle.emit("whisper-core-diarized-result", &d_payload);
}

// The decoder counts only delivered frames. The stereo WAV also includes
// padding for interrupted sources. Keep prior offsets for delayed commits.
#[derive(Default)]
struct SegmentClock(Vec<(i64,i64)>);
impl SegmentClock {
    fn observe(&mut self, frames:usize, count:usize, end_ms:i64) {
        let start=(frames/16) as i64;
        let offset=(end_ms-((frames+count)/16) as i64).max(-start);
        if self.0.last().is_none_or(|&(_,prior)| prior.abs_diff(offset)>=100) {
            self.0.push((start,offset));
        }
    }
    fn offset(&self,ms:i64)->i64 {
        self.0.iter().rev().find(|&&(at,_)|at<=ms).map_or(0,|&(_,offset)|offset)
    }
}

#[test]
fn clock_handles_late_start_jitter_and_source_gap() {
    let mut clock=SegmentClock::default();
    clock.observe(0,16000,1400);
    clock.observe(16000,16000,2408);
    clock.observe(32000,16000,7400);
    assert_eq!(clock.offset(1500),400);
    assert_eq!(clock.offset(2100),4400);
}

// Visual feedback only. This never gates audio or changes decoder input.
struct LevelMeter {
    last_sent: Instant,
    since: Instant,
    energy: f64,
    count: usize,
    last: u8,
}

impl LevelMeter {
    fn new() -> Self {
        Self { last_sent: Instant::now(), since: Instant::now(), energy: 0.0, count: 0, last: 0 }
    }

    fn push(&mut self, samples: &[f32], now: Instant) -> Option<u8> {
        self.energy += samples.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>();
        self.count += samples.len();
        if self.count == 0 || now.duration_since(self.since) < Duration::from_millis(100) {
            return None;
        }
        let rms = (self.energy / self.count as f64).sqrt();
        self.energy = 0.0;
        self.count = 0;
        self.since = now;
        let level = ((rms * 100.0).ln_1p() * 32.0).round().clamp(0.0, 100.0) as u8;
        // A silent heartbeat distinguishes quiet input from a stalled source.
        let changed = level != 0 || self.last != 0 ||
            now.duration_since(self.last_sent) >= Duration::from_secs(2);
        if changed { self.last_sent = now; }
        self.last = level;
        changed.then_some(level)
    }
}

#[test]
fn meter_is_rate_limited_and_returns_to_idle() {
    let mut meter = LevelMeter::new();
    let start = meter.since;
    let at = |ms| start + Duration::from_millis(ms);
    assert_eq!(meter.push(&[0.1; 80], at(50)), None);
    assert!(meter.push(&[-0.1; 80], at(100)).unwrap() > 0);
    assert_eq!(meter.push(&[0.0; 160], at(200)), Some(0));
    assert_eq!(meter.push(&[0.0; 160], at(300)), None);
    assert_eq!(meter.push(&[1.0; 160], at(400)), Some(100));
    assert_eq!(meter.push(&[0.; 160], at(500)), Some(0));
    assert_eq!(meter.push(&[0.; 160], at(2500)), Some(0));
}

struct ChannelStream<'m> {
    meter: LevelMeter,
    decoder: Box<dyn LiveDecoder + 'm>,
    history: VecDeque<f32>,
    frames: usize,
    clock: SegmentClock,
    pending: VecDeque<TranscriptSegment>,
    partial: String,
    #[cfg(feature = "diarization")]
    failed: bool,
}

impl<'m> ChannelStream<'m> {
    fn new(decoder: Box<dyn LiveDecoder + 'm>) -> Self {
        Self {
            decoder,
            meter: LevelMeter::new(),
            history: VecDeque::new(),
            frames: 0,
            clock: SegmentClock::default(),
            pending: VecDeque::new(),
            partial: String::new(),
            #[cfg(feature = "diarization")]
            failed: false,
        }
    }
    fn process<R: Runtime>(
        &mut self,
        pcm: Option<&[f32]>,
        end_ms: i64,
        channel: AudioChannel,
        app: &AppHandle<R>,
        #[cfg(feature = "diarization")] diarization: &Arc<
            Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
        >,
    ) {
        let start = Instant::now();
        let events = if let Some(data) = pcm {
            if let Some(level) = self.meter.push(data, start) {
                let _ = app.emit("whisper-core-level", (channel, level));
            }
            self.clock.observe(self.frames, data.len(), end_ms);
            self.history.extend(data);
            self.frames += data.len();
            let extra = self.history.len().saturating_sub(36 * 16000);
            self.history.drain(..extra);
            self.decoder.push(data)
        } else {
            self.decoder.finish()
        };
        // Feed every remote sample, even during silence. A decoder commit may
        // arrive before the speaker model has completed its right context.
        #[cfg(feature = "diarization")]
        let ready = if channel == AudioChannel::System && !self.failed {
            let mut guard = diarization.lock().expect("diarization mutex poisoned");
            if let Some(pipe) = guard.as_mut() {
                match pipe.feed(pcm.unwrap_or_default(), pcm.is_none()) {
                    Ok(Some(through)) if pcm.is_some() => through,
                    Ok(_) => i64::MAX,
                    Err(e) => {
                        self.failed = true;
                        error!("Live speaker attribution failed: {e}");
                        let _ = app.emit("whisper-core-diarization-failed", ());
                        i64::MAX
                    }
                }
            } else { i64::MAX }
        } else { i64::MAX };
        #[cfg(not(feature = "diarization"))]
        let ready = i64::MAX;

        let mut changed = !events.is_empty();
        for event in events {
            match event {
                StreamEvent::Partial(text) => self.partial = text,
                StreamEvent::Commit(segment) => {
                    self.partial.clear();
                    self.pending.push_back(segment);
                }
            }
        }
        while self.pending.front().is_some_and(|s| s.end_ms <= ready) {
            let mut segment = self.pending.pop_front().unwrap();
            changed = true;
            let first = self.frames - self.history.len();
            let begin = ((segment.start_ms.max(0) as usize) * 16).clamp(first, self.frames);
            let end = ((segment.end_ms.max(0) as usize) * 16).clamp(begin, self.frames);
            let audio: Vec<_> = self
                .history
                .range(begin - first..end - first)
                .copied()
                .collect();
            let shift = (begin / 16) as i64;
            segment.start_ms -= shift;
            segment.end_ms -= shift;
            for w in &mut segment.words {
                w.start_ms -= shift;
                w.end_ms -= shift;
            }
            emit_segments(
                vec![segment],
                &audio,
                self.clock.offset(shift) + shift,
                channel,
                app,
                start,
                #[cfg(feature = "diarization")]
                Some(shift),
                #[cfg(feature = "diarization")]
                diarization,
            );
        }
        // Keep the text visible while waiting. Only finalized segments reach
        // the archive, assistant or the voice profile sampler.
        if changed {
            let text = self.pending.iter().map(|s| s.text.trim())
                .chain([self.partial.trim()]).filter(|s| !s.is_empty())
                .collect::<Vec<_>>().join(" ");
            let _ = app.emit("whisper-core-partial-result", serde_json::json!({
                "text":text,"channel":channel,"segment_index":0,"start_ms":end_ms,
                "end_ms":end_ms,"is_partial":true
            }));
        }
    }
}


// Backends without a streaming decoder still need bounded batches. Never
// discard a quiet frame or a short final fragment based on amplitude.
#[cfg(not(feature = "vad"))]
struct RawChunks {
    samples: Vec<f32>,
    limit: usize,
}

#[cfg(not(feature = "vad"))]
impl RawChunks {
    fn process_samples(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        self.samples.extend_from_slice(samples);
        if self.samples.len() >= self.limit {
            vec![std::mem::take(&mut self.samples)]
        } else {
            vec![]
        }
    }

    fn flush(&mut self) -> Option<Vec<f32>> {
        (!self.samples.is_empty()).then(|| std::mem::take(&mut self.samples))
    }
}

#[cfg(all(test, not(feature = "vad")))]
#[test]
fn raw_chunks_preserve_quiet_audio_and_short_tail() {
    let mut raw = RawChunks { samples: Vec::new(), limit: 512 };
    let quiet = [0.0001; 512];
    assert_eq!(raw.process_samples(&quiet), vec![quiet.to_vec()]);
    assert!(raw.process_samples(&quiet[..13]).is_empty());
    assert_eq!(raw.flush().unwrap(), quiet[..13]);
    assert!(raw.flush().is_none());
}
