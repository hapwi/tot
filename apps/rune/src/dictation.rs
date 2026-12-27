mod engine;
mod fillers;
mod microphone;
use engine::{CHUNK, Job, TotSpeech, Weights};
use std::sync::atomic::{AtomicBool, Ordering};
pub(crate) mod local;
pub(crate) mod model;

use microphone::{Resampler, microphone_error, open_microphone};
use cpal::traits::StreamTrait;
use std::{
    sync::{
        Arc, Mutex,
        mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel},
    },
    time::{Duration, Instant},
};

const RATE: u32 = 16_000;
const LIMIT: Duration = Duration::from_secs(300);
const MAX_SAMPLES: usize = RATE as usize * LIMIT.as_secs() as usize;
const NO_SPEECH: &str = "No speech detected. Check your microphone and try again.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Preparing,
    Recording,
    Recorded,
    Transcribing,
}

const BARS: usize = 64;
const BAR_SAMPLES: usize = RATE as usize / 25;

fn push_level(levels: &mut [u8; BARS], samples: &[f32]) {
    let peak = samples.iter().fold(0f32, |p, v| p.max(v.abs()));
    let previous = levels[BARS - 1];
    levels.rotate_left(1);
    levels[BARS - 1] = microphone::peak_level(peak).max(previous / 2);
}

enum Event {
    Audio(Vec<u8>),
    Transcript(String),
    Recording,
    Recorded,
    Finished(Result<String, String>),
}

type Recipient = crate::workspace_view::composer_commands::Recipient;

struct Session {
    raw: bool,
    recording: Arc<Mutex<Recording>>,
    measured: usize,
    levels: [u8; BARS],
    phase: Phase,
    finish: Sender<()>,
    stopped: Arc<AtomicBool>,
    events: Receiver<Event>,
    recipient: Option<Recipient>,
}

impl Session {
    // The decoder can spend several frames loading weights or processing speech.
    // Never wait for it or the microphone, or replay a backlog of stale bars.
    fn sample_meter(&mut self) -> bool {
        let Ok(state) = self.recording.try_lock() else { return false };
        let end = state.pcm.len() / BAR_SAMPLES * BAR_SAMPLES;
        if end <= self.measured {
            return false;
        }
        let start = self.measured.max(end.saturating_sub(BARS * BAR_SAMPLES));
        let previous = self.levels;
        for samples in state.pcm[start..end].chunks_exact(BAR_SAMPLES) {
            push_level(&mut self.levels, samples);
        }
        self.measured = end;
        previous != self.levels
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}

#[derive(Default)]
pub(crate) struct Dictation {
    speech: TotSpeech,
    pub(crate) audio: Option<Vec<u8>>,
    session: Option<Session>,
    pub(crate) notice: Option<String>,
    pub(crate) setup: bool,
    pub(crate) preview: String,
}

impl Dictation {
    pub(crate) fn levels(&self) -> &[u8] {
        self.session.as_ref().map_or(&[], |s| &s.levels[..])
    }

    pub(crate) fn phase(&self) -> Option<Phase> {
        self.session.as_ref().map(|session| session.phase)
    }

    pub(crate) fn raw(&self) -> bool {
        self.session.as_ref().is_some_and(|session| session.raw)
    }

    pub(crate) fn start(&mut self, wake: Option<rune::Waker>, recipient: Option<Recipient>, raw: bool) {
        if self.session.is_some() {
            return;
        }
        self.notice = None;
        self.setup = false;
        self.preview.clear();
        if !raw && let Ok(dir) = local::directory()
            && !model::installed(&dir)
            && local::asset_status(&dir).is_err()
        {
            self.setup = true;
            return;
        }
        let recording = Arc::new(Mutex::new(Recording::default()));
        let (finish, commands) = channel();
        let (events, reply) = channel();
        let stopped = Arc::new(AtomicBool::new(false));
        if self
            .speech
            .start(Job {
                raw,
                recording: recording.clone(),
                commands,
                stopped: stopped.clone(),
                events,
                wake,
            })
            .is_err()
        {
            self.notice = Some("Tot couldn’t start dictation. Try again.".into());
            return;
        }
        self.session = Some(Session {
            raw,
            recording,
            measured: 0,
            phase: Phase::Preparing,
            levels: [0; BARS],
            finish,
            stopped,
            events: reply,
            recipient,
        });
    }

    pub(crate) fn finish(&mut self) {
        if let Some(session) = &mut self.session
            && matches!(session.phase, Phase::Recording | Phase::Recorded)
        {
            session.phase = Phase::Transcribing;
            session.stopped.store(true, Ordering::Release);
            let _ = session.finish.send(());
        }
    }

    pub(crate) fn cancel(&mut self) {
        self.audio = None;
        self.session = None;
        self.notice = None;
        self.setup = false;
        self.preview.clear();
    }

    pub(crate) fn poll(
        &mut self,
        editor: &mut rune::TextEdit,
        recipient: Option<&Recipient>,
    ) -> bool {
        let Some(session) = &mut self.session else {
            return false;
        };
        if session.recipient.as_ref() != recipient {
            self.cancel();
            return true;
        }
        let mut changed = session.phase == Phase::Recording && session.sample_meter();
        loop {
            match session.events.try_recv() {
                Ok(Event::Audio(wav)) => {
                    self.session = None;
                    self.audio = Some(wav);
                    return true;
                }
                Ok(Event::Transcript(text)) => self.preview = text,
                Ok(Event::Recording) => session.phase = Phase::Recording,
                Ok(Event::Recorded) if session.phase != Phase::Transcribing => {
                    session.phase = Phase::Recorded
                }
                Ok(Event::Recorded) => {}
                Ok(Event::Finished(result)) => {
                    self.session = None;
                    self.preview.clear();
                    self.notice = match result {
                        Ok(text) if append(editor, &text) => None,
                        Ok(_) => Some(NO_SPEECH.into()),
                        Err(error) => Some(error),
                    };
                    return true;
                }
                Err(TryRecvError::Empty) => return changed,
                Err(TryRecvError::Disconnected) => {
                    self.session = None;
                    self.preview.clear();
                    self.notice = Some("Dictation stopped unexpectedly. Try again.".into());
                    return true;
                }
            }
            changed = true;
        }
    }
}

fn append(editor: &mut rune::TextEdit, transcript: &str) -> bool {
    let transcript = transcript.trim();
    if transcript.is_empty() {
        return false;
    }
    let separator = match editor.text.chars().next_back() {
        Some(last) if !last.is_whitespace() => " ",
        _ => "",
    };
    editor.set_caret(editor.text.len());
    editor.insert(&format!("{separator}{transcript}"));
    true
}

#[derive(Default)]
struct Recording {
    pcm: Vec<f32>,
    error: Option<String>,
}

fn record(
    recording: Arc<Mutex<Recording>>,
    commands: &Receiver<()>,
    post: &impl Fn(Event),
    stopped: &Arc<AtomicBool>,
    weights: &mut Weights,
    raw: bool,
) -> Result<Option<String>, String> {
    let cancelled = || matches!(commands.try_recv(), Err(TryRecvError::Disconnected));
    let dir = if raw { Default::default() } else { local::directory()? };
    let streaming = !raw && model::installed(&dir);
    // Keep existing manual Whisper installations usable offline.
    let legacy = if !raw && !streaming {
        local::Recognizer::prepare(&dir, &cancelled)?
    } else {
        None
    };
    let mut processed = 0;
    if cancelled() {
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    if !microphone::authorize_microphone(cancelled)? {
        return Ok(None);
    }

    let audio = open_microphone(
        &cpal::default_host(),
        {
            let recording = recording.clone();
            let stopped = stopped.clone();
            move |rate| {
                let mut filter = engine::InputFilter::new(rate);
                let mut resampler = Resampler::new(rate, RATE);
                let mut samples = Vec::new();
                move |mono: &mut [f32]| {
                    if stopped.load(Ordering::Acquire) {
                        return;
                    }
                    filter.apply(mono);
                    samples.clear();
                    resampler.process(mono, &mut samples);
                    if let Ok(mut state) = recording.lock() {
                        let room = MAX_SAMPLES.saturating_sub(state.pcm.len());
                        state
                            .pcm
                            .extend(samples.iter().take(room).map(|value| value.clamp(-1., 1.)));
                    }
                }
            }
        },
        {
            let recording = recording.clone();
            move |error| {
                if !matches!(
                    error.kind(),
                    cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied
                ) && let Ok(mut state) = recording.lock()
                {
                    state.error = Some(microphone_error(error));
                }
            }
        },
    )?;
    if cancelled() {
        return Ok(None);
    }
    audio.play().map_err(microphone_error)?;
    post(Event::Recording);
    let start = Instant::now();
    // Buffer the first syllable while the cold model loads. Finish stops
    // capture even if the decoder is still processing the previous block.
    let mut session = streaming.then(|| weights.session(&dir)).transpose()?;
    let mut stream = session
        .as_mut()
        .map(|engine| engine.stream(&Default::default(), &engine::options()))
        .transpose()
        .map_err(|_| "Couldn’t start live transcription. Try again.")?;
    let finished = loop {
        let command = commands.recv_timeout(Duration::from_millis(20));
        if command == Err(RecvTimeoutError::Disconnected) {
            return Ok(None);
        }
        if let Some(error) = recording.lock()
            .map_err(|_| "The microphone stopped recording. Try again.")?.error.take()
        {
            return Err(error);
        }
        if command.is_ok() {
            break true;
        }
        if let Some(stream) = &mut stream {
            let batch = {
                let state = recording
                    .lock()
                    .map_err(|_| "The microphone stopped recording.")?;
                let end = state.pcm.len() / CHUNK * CHUNK;
                state.pcm[processed..end].to_vec()
            };
            let mut changed = false;
            for chunk in batch.chunks(CHUNK) {
                if stopped.load(Ordering::Acquire) {
                    break;
                }
                changed |= feed(stream, chunk)?;
                processed += chunk.len();
            }
            if changed {
                post(Event::Transcript(stream.text().display()));
            }
        }
        if start.elapsed() >= LIMIT {
            break false;
        }
    };
    drop(audio);
    if !finished {
        post(Event::Recorded);
        if commands.recv().is_err() {
            return Ok(None);
        }
    }
    let pcm = {
        let mut state = recording
            .lock()
            .map_err(|_| "The microphone stopped recording. Try again.")?;
        std::mem::take(&mut state.pcm)
    };
    if pcm.len() < (RATE / 10) as usize || pcm.iter().all(|sample| *sample == 0.) {
        return Err(NO_SPEECH.into());
    }
    if cancelled() {
        return Ok(None);
    }
    if let Some(stream) = &mut stream {
        for chunk in pcm[processed..].chunks(CHUNK) {
            if cancelled() {
                return Ok(None);
            }
            feed(stream, chunk)?;
        }
        stream
            .finalize()
            .map_err(|_| "Couldn’t finish transcription. Please try again.")?;
        return fillers::finish(stream.text().full, local::cleanup_enabled(&dir)).map(Some);
    }
    let samples: Vec<_> = pcm.iter().map(|value| (value * f32::from(i16::MAX)) as i16).collect();
    if raw {
        post(Event::Audio(local::wav(&samples)));
        return Ok(None);
    }
    match legacy {
        Some(recognizer) => {
            recognizer.transcribe(&samples, &cancelled)
        }
        None => Ok(None),
    }
}

fn feed(stream: &mut transcribe_cpp::Stream<'_>, pcm: &[f32]) -> Result<bool, String> {
    stream
        .feed(pcm)
        .map(|update| update.result_changed)
        .map_err(|_| "Local transcription stopped. Please try again.".into())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn finished_audio(wav: Vec<u8>) -> Dictation {
        let mut draft = fixture().0;
        let (events, reply) = channel();
        let session = draft.session.as_mut().unwrap();
        session.raw = true;
        session.events = reply;
        events.send(Event::Audio(wav)).unwrap();
        draft
    }

    #[test]
    fn dictation_meter_advances_without_decoder_events_and_never_waits_for_capture() {
        let (mut draft, _complete) = fixture();
        let recording = draft.session.as_ref().unwrap().recording.clone();
        let mut editor = rune::TextEdit::new("");
        draft.preview = "Hello".into();
        let mut capture = recording.lock().unwrap();
        capture.pcm.extend([0.2; BAR_SAMPLES + 1]);
        assert!(!draft.poll(&mut editor, None));
        drop(capture);
        assert!(draft.poll(&mut editor, None));
        let first = draft.levels()[BARS - 1];
        assert!(first > 0);
        assert!(!draft.poll(&mut editor, None));
        recording.lock().unwrap().pcm.extend([0.6; BAR_SAMPLES - 1]);
        assert!(draft.poll(&mut editor, None));
        assert_eq!(draft.levels()[BARS - 2], first);
        assert!(draft.levels()[BARS - 1] > first);
        assert_eq!(draft.preview, "Hello");
    }

    #[test]
    fn dictation_wave_tracks_speech_and_decays_to_silence() {
        let mut levels = [0; BARS];
        push_level(&mut levels, &[0.001]);
        assert_eq!(levels[BARS - 1], 0);
        push_level(&mut levels, &[-0.2]);
        let speech = levels[BARS - 1];
        assert!(speech > 50);
        push_level(&mut levels, &[0.]);
        assert_eq!(levels[BARS - 2], speech);
        assert_eq!(levels[BARS - 1], speech / 2);
        for _ in 0..BARS + 8 { push_level(&mut levels, &[0.]); }
        assert_eq!(levels, [0; BARS]);
    }

    pub(crate) fn waveform_fixture() -> Dictation {
        let mut recording = fixture().0;
        let levels = &mut recording.session.as_mut().unwrap().levels;
        for i in 0..BARS {
            let envelope = (i as f32 * 0.16).sin().powi(4);
            push_level(levels, &[0.3 * envelope * (i as f32 * 1.3).cos()]);
        }
        recording
    }

    pub(crate) fn fixture() -> (Dictation, impl Fn(Result<String, String>)) {
        let (events, reply) = channel();
        let (finish, _) = channel();
        (
            Dictation {
                session: Some(Session {
                    raw: false,
                    recording: Default::default(),
                    measured: 0,
                    phase: Phase::Recording,
                    levels: [0; BARS],
                    finish,
                    stopped: Arc::new(AtomicBool::new(false)),
                    events: reply,
                    recipient: None,
                }),
                ..Default::default()
            },
            move |result| {
                let _ = events.send(Event::Finished(result));
            },
        )
    }

    #[test]
    fn dictation_appends_at_the_end_without_replacing_selected_or_typed_text() {
        let (mut dictation, complete) = fixture();
        let mut editor = rune::TextEdit::new("Typed résumé.");
        editor.set_caret(0);
        editor.insert("My ");
        let stopped = dictation.session.as_ref().unwrap().stopped.clone();
        dictation.finish();
        assert!(stopped.load(Ordering::Acquire));
        assert_eq!(editor.text, "My Typed résumé.");
        complete(Ok("  Add this.  ".into()));
        assert!(dictation.poll(&mut editor, None));
        assert_eq!(editor.text, "My Typed résumé. Add this.");
        editor.insert(" Edited.");
        assert_eq!(editor.text, "My Typed résumé. Add this. Edited.");
    }

    #[test]
    fn dictation_cancellation_and_errors_leave_the_existing_draft_intact() {
        let (mut dictation, complete) = fixture();
        let mut editor = rune::TextEdit::new("My draft\n");
        dictation.cancel();
        complete(Ok("Discarded".into()));
        assert!(!dictation.poll(&mut editor, None));
        assert_eq!(editor.text, "My draft\n");

        let (mut dictation, complete) = fixture();
        complete(Err("Microphone access denied".into()));
        assert!(dictation.poll(&mut editor, None));
        assert_eq!(
            dictation.notice.as_deref(),
            Some("Microphone access denied")
        );
        assert_eq!(editor.text, "My draft\n");
        assert!(append(&mut editor, "Next line."));
        assert_eq!(editor.text, "My draft\nNext line.");
    }
}
