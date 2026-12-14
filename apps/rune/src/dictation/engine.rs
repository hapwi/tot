//! Tot Speech keeps weights warm across nearby drafts. Audio, decoder state
//! and pending words live only for one recording.
use super::{Event, RATE, model, record};
use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::Path,
    sync::{
        Arc,
        atomic::AtomicBool,
        mpsc::{Receiver, Sender, SyncSender, sync_channel},
    },
    time::Duration,
};
use transcribe_cpp::{
    Model, ParakeetBufferedStreamOptions, SessionOptions, StreamExtension, StreamOptions,
};

pub(super) struct Job {
    pub raw: bool,
    pub recording: Arc<std::sync::Mutex<super::Recording>>,
    pub commands: Receiver<()>,
    pub stopped: Arc<AtomicBool>,
    pub events: Sender<Event>,
    pub wake: Option<rune::Waker>,
}

#[derive(Default)]
pub(super) struct TotSpeech(Option<SyncSender<Job>>);

impl TotSpeech {
    pub fn start(&mut self, job: Job) -> std::io::Result<()> {
        // A zero-capacity handoff only succeeds when a warm worker actually
        // accepted this draft. Never queue it behind a cancelled transcription.
        let first = match &self.0 {
            Some(sender) => match sender.try_send(job) {
                Ok(()) => return Ok(()),
                Err(
                    std::sync::mpsc::TrySendError::Full(job)
                    | std::sync::mpsc::TrySendError::Disconnected(job),
                ) => job,
            },
            None => job,
        };
        let (send, receive) = sync_channel(0);
        std::thread::Builder::new()
            .name("tot-speech".into())
            .spawn(move || {
                let mut weights = Weights::default();
                let mut next = Some(first);
                while let Some(job) = next {
                    let post = |event| {
                        if job.events.send(event).is_ok()
                            && let Some(wake) = &job.wake
                        {
                            wake();
                        }
                    };
                    match record(job.recording.clone(), &job.commands, &post, &job.stopped, &mut weights, job.raw) {
                        Ok(None) => {}
                        Ok(Some(text)) => post(Event::Finished(Ok(text))),
                        Err(error) => post(Event::Finished(Err(error))),
                    }
                    drop(job);
                    next = receive.recv_timeout(Duration::from_secs(90)).ok();
                }
            })?;
        self.0 = Some(send);
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Weights(Option<((u64, u64), Model)>);

impl Weights {
    pub fn session(&mut self, dir: &Path) -> Result<transcribe_cpp::Session, String> {
        let path = dir.join(model::NAME);
        let missing =
            "Couldn’t open Parakeet. Choose Repair model in Settings › General › Dictation.";
        let file = fs::metadata(&path).map_err(|_| missing)?;
        // Setup atomically replaces the file. Don't reuse an old mapping.
        let key = (file.dev(), file.ino());
        if self.0.as_ref().is_none_or(|(id, _)| *id != key) {
            let loaded = Model::load(path);
            model::record_load(key, loaded.is_ok());
            self.0 = Some((key, loaded.map_err(|_| missing)?));
        }
        let (_, model) = self.0.as_ref().ok_or(missing)?;
        let cores = std::thread::available_parallelism().map_or(2, usize::from);
        model
            .session_with(&SessionOptions {
                n_threads: (cores / 2).clamp(2, 8).min(cores) as i32,
                ..Default::default()
            })
            .map_err(|_| "Couldn’t start speech recognition. Free some memory and retry.".into())
    }
}

pub(super) const CHUNK: usize = RATE as usize * 80 / 1000;

pub(super) fn options() -> StreamOptions {
    // Keep the trained 13-frame chunk. Seven frames of lookahead let words
    // appear earlier while retaining context across chunk boundaries.
    StreamOptions {
        family: Some(StreamExtension::ParakeetBuffered(
            ParakeetBufferedStreamOptions {
                chunk_ms: Some(1040),
                right_ms: Some(560),
                left_ms: None,
            },
        )),
        ..Default::default()
    }
}

// A linear resampler alone aliases high-frequency microphone noise into the
// speech band. Two Butterworth sections suppress it before conversion to 16 kHz.
pub(super) struct InputFilter {
    stages: Option<[LowPass; 2]>,
}

impl InputFilter {
    pub fn new(rate: u32) -> Self {
        Self {
            stages: (rate > RATE).then(|| {
                let k = (std::f32::consts::PI * 7_000. / rate as f32).tan();
                [0.5411961, 1.306563].map(|q| {
                    let norm = 1. / (1. + k / q + k * k);
                    LowPass {
                        b0: k * k * norm,
                        a1: 2. * (k * k - 1.) * norm,
                        a2: (1. - k / q + k * k) * norm,
                        z1: 0.,
                        z2: 0.,
                    }
                })
            }),
        }
    }

    pub fn apply(&mut self, mono: &mut [f32]) {
        let Some(stages) = &mut self.stages else {
            return;
        };
        for stage in stages {
            for x in mono.iter_mut() {
                let b = *x * stage.b0;
                let y = b + stage.z1;
                stage.z1 = 2. * b - stage.a1 * y + stage.z2;
                stage.z2 = b - stage.a2 * y;
                *x = y;
            }
        }
    }
}

struct LowPass {
    b0: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dictation_preserves_speech_and_attenuates_aliases_across_callbacks() {
        for rate in [44_100, 48_000, 96_000] {
            let gain = |hz: f32| {
                let mut input: Vec<_> = (0..4096)
                    .map(|n| (std::f32::consts::TAU * n as f32 * hz / rate as f32).sin())
                    .collect();
                let mut filter = InputFilter::new(rate);
                for chunk in input.chunks_mut(127) {
                    filter.apply(chunk);
                }
                input[256..].iter().map(|x| x * x).sum::<f32>() / 1920.
            };
            assert!((0.98..1.02).contains(&gain(2_000.)));
            assert!(gain(14_000.) < 0.01);
        }
        let mut signal = [0.5, -0.4, 0.2];
        InputFilter::new(RATE).apply(&mut signal);
        assert_eq!(signal, [0.5, -0.4, 0.2]);
    }
}
