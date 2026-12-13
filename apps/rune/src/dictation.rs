pub(crate) mod local;
pub(crate) mod model;

use crate::voice::{Resampler, microphone_error, open_microphone};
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

enum Event {
    Transcript(String),
    Recording,
    Recorded,
    Finished(Result<String, String>),
}

type Recipient = crate::workspace_view::composer_commands::Recipient;

struct Session {
    phase: Phase,
    finish: Sender<()>,
    events: Receiver<Event>,
    recipient: Option<Recipient>,
}

#[derive(Default)]
pub(crate) struct Dictation {
    session: Option<Session>,
    pub(crate) notice: Option<String>,
    pub(crate) setup: bool,
    pub(crate) preview: String,
}

impl Dictation {
    pub(crate) fn phase(&self) -> Option<Phase> {
        self.session.as_ref().map(|session| session.phase)
    }

    pub(crate) fn start(
        &mut self,
        wake: Option<rune::Waker>,
        recipient: Option<Recipient>,
    ) {
        if self.session.is_some() {
            return;
        }
        self.notice = None;
        self.setup = false;
        self.preview.clear();
        if let Ok(dir) = local::directory()
            && !model::installed(&dir) && local::asset_status(&dir).is_err() {
            self.setup = true;
            return;
        }
        let (finish, commands) = channel();
        let (events, reply) = channel();
        let worker = std::thread::Builder::new()
            .name("tot-dictation".into())
            .spawn(move || {
                let post = |event| {
                    let _ = events.send(event);
                    if let Some(wake) = &wake {
                        wake();
                    }
                };
                match record(&commands, &post) {
                    Ok(None) => {}
                    Ok(Some(text)) => post(Event::Finished(Ok(text))),
                    Err(error) => post(Event::Finished(Err(error))),
                }
            });
        if worker.is_err() {
            self.notice = Some("Tot couldn’t start dictation. Try again.".into());
            return;
        }
        self.session = Some(Session {
            phase: Phase::Preparing,
            finish,
            events: reply,
            recipient,
        });
    }

    pub(crate) fn finish(&mut self) {
        if let Some(session) = &mut self.session
            && matches!(session.phase, Phase::Recording | Phase::Recorded)
        {
            session.phase = Phase::Transcribing;
            let _ = session.finish.send(());
        }
    }

    pub(crate) fn cancel(&mut self) {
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
        let mut changed = false;
        loop {
            match session.events.try_recv() {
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
    pcm: Vec<i16>,
    error: Option<String>,
}

fn record(
    commands: &Receiver<()>,
    post: &impl Fn(Event),
) -> Result<Option<String>, String> {
    let cancelled = || matches!(commands.try_recv(), Err(TryRecvError::Disconnected));
    let dir = local::directory()?;
    let mut session = model::installed(&dir).then(|| model::load(&dir)).transpose()?;
    let mut stream = session.as_mut().map(|engine| engine.stream(&Default::default(), &Default::default()))
        .transpose().map_err(|_| "Couldn’t start live transcription. Try again.")?;
    // Keep existing manual Whisper installations usable offline.
    let legacy = if stream.is_none() { local::Recognizer::prepare(&dir, &cancelled)? } else { None };
    let mut processed = 0;
    if cancelled() {
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    if !crate::voice::authorize_microphone(cancelled)? {
        return Ok(None);
    }

    let recording = Arc::new(Mutex::new(Recording::default()));
    let audio = open_microphone(
        &cpal::default_host(),
        {
            let recording = recording.clone();
            move |rate| {
                let mut resampler = Resampler::new(rate, RATE);
                let mut samples = Vec::new();
                move |mono: &mut [f32]| {
                    if let Ok(mut state) = recording.lock() {
                        let room = MAX_SAMPLES.saturating_sub(state.pcm.len());
                        samples.clear();
                        resampler.process(mono, &mut samples);
                        state.pcm.extend(
                            samples
                                .iter()
                                .take(room)
                                .map(|value| (value.clamp(-1., 1.) * f32::from(i16::MAX)) as i16),
                        );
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
    let finished = loop {
        let command = commands.recv_timeout(Duration::from_millis(50));
        if command == Err(RecvTimeoutError::Disconnected) {
            return Ok(None);
        }
        {
            let mut state = recording
                .lock()
                .map_err(|_| "The microphone stopped recording. Try again.")?;
            if let Some(error) = state.error.take() {
                return Err(error);
            }
        }
        if command.is_ok() {
            break true;
        }
        if let Some(stream) = &mut stream {
            let chunk = {
                let state = recording.lock().map_err(|_| "The microphone stopped recording.")?;
                if state.pcm.len() >= processed + CHUNK {
                    Some(state.pcm[processed..processed + CHUNK].to_vec())
                } else { None }
            };
            if let Some(chunk) = chunk {
                if feed(stream, &chunk)? { post(Event::Transcript(stream.text().display())); }
                processed += CHUNK;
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
    if pcm.len() < (RATE / 10) as usize || pcm.iter().all(|sample| *sample == 0) {
        return Err(NO_SPEECH.into());
    }
    if cancelled() {
        return Ok(None);
    }
    if let Some(stream) = &mut stream {
        for chunk in pcm[processed..].chunks(CHUNK) {
            if cancelled() { return Ok(None); }
            feed(stream, chunk)?;
        }
        stream.finalize().map_err(|_| "Couldn’t finish transcription. Please try again.")?;
        let text = stream.text().full;
        return Ok(Some(if local::cleanup_enabled(&dir) {
            local::remove_leading_hesitations(text.trim()).to_owned()
        } else { text }));
    }
    match legacy {
        Some(recognizer) => recognizer.transcribe(&pcm, &cancelled),
        None => Ok(None),
    }
}

const CHUNK: usize = RATE as usize / 5;
fn feed(stream: &mut transcribe_cpp::Stream<'_>, pcm: &[i16]) -> Result<bool, String> {
    let samples: Vec<_> = pcm.iter().map(|&n| f32::from(n) / 32768.).collect();
    stream.feed(&samples).map(|update| update.result_changed)
        .map_err(|_| "Local transcription stopped. Please try again.".into())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn fixture() -> (Dictation, impl Fn(Result<String, String>)) {
        let (events, reply) = channel();
        let (finish, _) = channel();
        (
            Dictation {
                session: Some(Session {
                    phase: Phase::Recording,
                    finish,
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
        dictation.finish();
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
