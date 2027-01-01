// Kaldi-compatible, 16 kHz, 25 ms Hamming frames, 10 ms stride, no dither.
use super::Result;
use ort::{session::Session, value::Tensor};
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{path::Path, sync::Arc};
pub(super) type Vector = Vec<f32>;
pub(super) const MIN_SCORE: f32 = 0.60;
const MARGIN: f32 = 0.12;
pub(super) struct Model {
    session: Session,
    fallback: Option<std::path::PathBuf>,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    filters: Vec<(usize, usize, f32)>,
}
fn inference_error(_: impl std::fmt::Display) -> String {
    "voice.model".into()
}
fn session(file: &Path, cache: Option<&Path>) -> Result<Session> {
    let mut builder = Session::builder()
        .map_err(inference_error)?
        .with_intra_threads(2)
        .map_err(inference_error)?;
    #[cfg(target_os = "macos")]
    if let Some(cache) = cache {
        use ort::ep::{
            coreml::{ComputeUnits, ModelFormat},
            CoreML,
        };
        std::fs::create_dir_all(cache).map_err(inference_error)?;
        // MLProgram produced NaNs for these dynamic inputs in the M5 benchmark.
        let ep = CoreML::default()
            .with_compute_units(ComputeUnits::CPUAndGPU)
            .with_model_format(ModelFormat::NeuralNetwork)
            .with_model_cache_dir(cache.to_string_lossy())
            .build()
            .error_on_failure();
        builder = builder
            .with_execution_providers([ep])
            .map_err(inference_error)?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = cache;
    builder.commit_from_file(file).map_err(inference_error)
}

impl Model {
    pub fn load(file: &Path, cache: Option<&Path>) -> Result<Self> {
        let accelerated = cache.filter(|_| cfg!(target_os = "macos")).and_then(|dir| {
            session(file, Some(dir))
                .map_err(|_| {
                    log::warn!("WeSpeaker CoreML unavailable, using CPU");
                })
                .ok()
        });
        let (session, fallback) = match accelerated {
            Some(model) => (model, Some(file.to_owned())),
            None => (session(file, None)?, None),
        };
        let mut filters = Vec::new();
        let mel = |f: f32| (1. + f / 700.).ln();
        for bin in 0..256 {
            let position =
                (mel(bin as f32 * 16000. / 512.) - mel(20.)) * 81. / (mel(8000.) - mel(20.));
            for filter in 0..80 {
                let weight = 1. - (position - filter as f32 - 1.).abs();
                if weight > 0. {
                    filters.push((bin, filter, weight))
                }
            }
        }
        let window = (0..400)
            .map(|j| 0.54 - 0.46 * (std::f32::consts::TAU * j as f32 / 399.).cos())
            .collect();
        Ok(Self {
            session,
            fallback,
            filters,
            window,
            fft: FftPlanner::new().plan_fft_forward(512),
        })
    }
    fn embed(&mut self, clip: &[f32]) -> Result<Vector> {
        if !clip.windows(2).any(|p| p[0] != p[1]) {
            return Err("voice.short".into());
        }
        let mut frame = [Complex32::default(); 512];
        let mut scratch = vec![Complex32::default(); self.fft.get_inplace_scratch_len()];
        let mut features = Vec::new();
        let mut sums = [0f64; 80];
        for x in clip.windows(400).step_by(160) {
            let dc = x.iter().sum::<f32>() / 400.;
            frame.fill(Complex32::default());
            let mut prev = x[0] - dc;
            for (j, v) in x.iter().enumerate() {
                let current = *v - dc;
                frame[j].re = (current - 0.97 * prev) * self.window[j] * 32768.;
                prev = current;
            }
            self.fft.process_with_scratch(&mut frame, &mut scratch);
            let mut bins = [0f32; 80];
            for &(k, j, w) in &self.filters {
                bins[j] += w * frame[k].norm_sqr()
            }
            for (j, value) in bins.iter().enumerate() {
                let log = value.max(f32::EPSILON).ln();
                sums[j] += log as f64;
                features.push(log)
            }
        }
        let rows = features.len() / 80;
        for (i, v) in features.iter_mut().enumerate() {
            *v -= (sums[i % 80] / rows as f64) as f32
        }
        // Retry the same features once, including non-finite/invalid vectors.
        // Stay on CPU for subsequent samples in this session.
        match self.infer(rows, &features) {
            Err(_) if self.fallback.is_some() => {
                log::warn!("WeSpeaker CoreML prediction failed, retrying on CPU");
                self.session = session(self.fallback.as_ref().unwrap(), None)?;
                self.fallback = None;
                self.infer(rows, &features)
            }
            result => result,
        }
    }
    fn infer(&mut self, rows: usize, features: &[f32]) -> Result<Vector> {
        let input =
            Tensor::from_array(([1, rows, 80], features.to_vec())).map_err(inference_error)?;
        let outputs = self
            .session
            .run(ort::inputs!["feats"=>input])
            .map_err(inference_error)?;
        let output = outputs.values().next().ok_or("voice.model")?;
        let (_, v) = output
            .try_extract_tensor::<f32>()
            .map_err(inference_error)?;
        normalize(v.to_vec())
    }
    pub fn fingerprint(&mut self, clips: &[Arc<[f32]>]) -> Result<Vector> {
        if clips.len() < 3 {
            return Err("voice.short".into());
        }
        let mut vectors = Vec::new();
        for c in clips {
            vectors.push(self.embed(c)?)
        }
        consensus(&vectors)
    }
}
pub fn similarity(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
pub fn normalize(mut v: Vector) -> Result<Vector> {
    let norm = similarity(&v, &v).sqrt();
    if v.len() != 256 || !norm.is_finite() || norm < 1e-6 {
        return Err("voice.model".into());
    }
    for f in &mut v {
        *f /= norm
    }
    Ok(v)
}
// Center on the best-supported example and discard outliers from mixed speaker slots.
fn consensus(v: &[Vector]) -> Result<Vector> {
    let support = |a: &Vector| v.iter().map(|b| similarity(a, b)).sum::<f32>();
    let best = v
        .iter()
        .max_by(|a, b| support(a).total_cmp(&support(b)))
        .ok_or("voice.short")?;
    let mut sum = vec![0.; 256];
    let mut count = 0;
    for a in v.iter().filter(|a| similarity(best, a) > 0.4) {
        count += 1;
        for (x, y) in sum.iter_mut().zip(a) {
            *x += y
        }
    }
    if count < 3 || count * 2 <= v.len() {
        return Err("voice.mixed".into());
    }
    normalize(sum)
}
pub fn winner(scores: &[f32]) -> Option<usize> {
    let (i, &first) = scores
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))?;
    (first >= MIN_SCORE
        && scores
            .iter()
            .enumerate()
            .all(|(j, &s)| i == j || first - s >= MARGIN))
    .then_some(i)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn abstain_on_ambiguous_or_unknown() {
        assert_eq!(winner(&[0.2, 0.74]), Some(1));
        assert_eq!(winner(&[0.78, 0.72]), None);
        assert_eq!(winner(&[0.39]), None);
        assert_eq!(winner(&[]), None);
    }
    #[test]
    fn discard_outliers() {
        let mut a = vec![0.; 256];
        a[0] = 1.;
        let mut b = vec![0.; 256];
        b[1] = 1.;
        assert_eq!(
            consensus(&[a.clone(), b.clone(), a.clone(), a.clone()]).unwrap(),
            a
        );
        assert!(consensus(&[a.clone(), b.clone(), a, b]).is_err());
    }
}
