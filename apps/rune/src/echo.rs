//! Acoustic echo cancellation for Live Voice on desktop microphones, using the `aec3` crate's
//! Rust port of WebRTC AEC3 (MIT OR BSD-3-Clause).
//!
//! The speaker callback records exactly what it plays into a shared reference queue. The
//! microphone callback feeds that reference to the canceller before each 10 ms microphone frame,
//! so the caller's voice comes through and Tot's own voice, heard back from the speakers, is
//! removed before barge-in detection or the provider ever hear it.

use crate::voice::Resampler;
use aec3::nodes::audio::AudioFormat;
use aec3::pipelines::linear::{self, LinearPipeline};
use std::collections::VecDeque;
use std::sync::Mutex;

/// Speaker audio kept for the canceller while the microphone is paused: one second.
pub(crate) fn render_capacity(output_rate: u32) -> usize { output_rate as usize }

/// The pipeline shares `Rc` buffers among its own nodes only, never outside it, so moving the
/// whole pipeline onto the audio thread once is sound.
struct Pipeline(LinearPipeline);
// SAFETY: every `Rc` inside the pipeline is owned by it and moves with it; none is cloned out.
unsafe impl Send for Pipeline {}

pub(crate) struct EchoCanceller {
    pipeline: Pipeline,
    frame: usize,
    to_wire: Resampler,
    render: Vec<f32>,
    capture: Vec<f32>,
    scratch: Vec<f32>,
}

impl EchoCanceller {
    /// A canceller at the wire `rate` for speaker audio played at `output_rate`, or `None` if
    /// the pipeline can't be built (the call then runs without it, as before).
    pub(crate) fn new(rate: u32, output_rate: u32) -> Option<Self> {
        let format = AudioFormat::ten_ms(rate, 1);
        let pipeline = linear::builder(format, format)
            // Typical desktop output plus input latency; AEC3 refines its own delay estimate.
            .initial_delay_ms(60)
            // The provider normalizes level itself; automatic gain would also lift room noise.
            .enable_gain_controller2(false)
            .build()
            .ok()?;
        Some(Self {
            pipeline: Pipeline(pipeline),
            frame: format.sample_count(),
            to_wire: Resampler::new(output_rate, rate),
            render: Vec::new(),
            capture: Vec::new(),
            scratch: Vec::new(),
        })
    }

    /// Removes the speaker's echo from `mic` (wire rate) and appends the cleaned audio to `out`,
    /// one sample out for each sample in (delayed by under one 10 ms frame).
    pub(crate) fn process(&mut self, speaker: &Mutex<VecDeque<f32>>, mic: &[f32], out: &mut Vec<f32>) {
        let played: Vec<f32> = speaker.lock().map(|mut queue| queue.drain(..).collect()).unwrap_or_default();
        self.to_wire.process(&played, &mut self.render);
        let frames = self.render.len() / self.frame;
        for chunk in self.render.chunks_exact(self.frame).take(frames) {
            let _ = self.pipeline.0.handle_render_frame(chunk);
        }
        self.render.drain(..frames * self.frame);
        self.capture.extend_from_slice(mic);
        let frames = self.capture.len() / self.frame;
        for i in 0..frames {
            let input = &self.capture[i * self.frame..(i + 1) * self.frame];
            self.scratch.clear();
            self.scratch.resize(self.frame, 0.);
            match self.pipeline.0.process_capture_frame(input, &mut self.scratch) {
                Ok(true) => out.extend_from_slice(&self.scratch),
                // Keep the provider's clock moving through a frame the canceller held back.
                _ => out.extend(std::iter::repeat_n(0., self.frame)),
            }
        }
        self.capture.drain(..frames * self.frame);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_a_delayed_copy_of_the_speaker_and_keeps_the_caller() {
        let rate = 24_000;
        let mut echo = EchoCanceller::new(rate, 48_000).unwrap();
        let speaker = Mutex::new(VecDeque::new());
        let tone = |t: f32, hz: f32| (t * hz * std::f32::consts::TAU).sin();
        let mut played = vec![0f32; 4_800];
        let mut room = Resampler::new(48_000, rate);
        // Speech is aperiodic; a repeating tone would make the echo delay ambiguous.
        let mut seed = 1u32;
        let mut noise = move || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 9) as f32 / 8_388_608. - 1.
        };
        let (mut echo_in, mut echo_out, mut voice_out) = (0f64, 0f64, 0f64);
        for block in 0..400 {
            // Tot plays at 48 kHz; the microphone hears it 50 ms later at half volume.
            let mut block_48 = Vec::with_capacity(960);
            for i in 0..960 {
                let t = (block * 960 + i) as f32 / 48_000.;
                block_48.push(0.3 * noise() * ((t * 1.7).sin().abs() + 0.1));
            }
            speaker.lock().unwrap().extend(block_48.iter().copied());
            // The room hears the speaker signal; model it at the wire rate.
            room.process(&block_48, &mut played);
            let start = played.len() - 480 - 1_200;
            let echo_part: Vec<f32> = played[start..start + 480].iter().map(|s| s * 0.5).collect();
            let caller = block >= 300;
            let mic: Vec<f32> = echo_part.iter().enumerate().map(|(i, e)| {
                let t = (block * 480 + i) as f32 / rate as f32;
                e + if caller { 0.2 * tone(t, 140.) } else { 0. }
            }).collect();
            let mut cleaned = Vec::new();
            echo.process(&speaker, &mic, &mut cleaned);
            assert_eq!(cleaned.len(), mic.len(), "one sample out for each in");
            let energy = |s: &[f32]| s.iter().map(|v| (*v as f64).powi(2)).sum::<f64>();
            if (200..300).contains(&block) { echo_in += energy(&echo_part); echo_out += energy(&cleaned); }
            if block >= 320 { voice_out += energy(&cleaned); }
        }
        let reduction = 10. * (echo_in / echo_out.max(1e-12)).log10();
        assert!(reduction > 25., "Tot's echo drops by {reduction:.1} dB");
        assert!(voice_out > echo_out * 4., "the caller's voice comes through");
    }
}
