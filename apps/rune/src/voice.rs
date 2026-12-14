//! Live Voice with the main Tot chat. The host runs the call: this side only captures the
//! microphone, plays Tot's audio and shows the host's state. Audio is 24 kHz mono PCM16 both ways.
//!
//! Desktop microphones have no system echo cancellation, so [`crate::echo`] removes Tot's own
//! voice from the microphone using what the speaker played. The microphone is still held from
//! the host while Tot's audio plays, and [`BargeIn`] listens to the cleaned signal for the caller
//! talking over it: a voice clearly louder than the echo that remains opens the microphone with
//! the words already said and stops Realtime playback locally.
//!
//! Calls can snooze: the host closes its provider session and this side stops capturing
//! the microphone until the caller selects Wake.

use crate::host::Host;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::ErrorKind,
    net::{TcpStream, ToSocketAddrs},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering},
        mpsc::{Receiver, Sender, TryRecvError, channel},
    },
    time::{Duration, Instant},
};
use tungstenite::{Error, Message, client::IntoClientRequest, http::header::SEC_WEBSOCKET_PROTOCOL};

const PROTOCOL: &str = "tot-voice-v1";
const RATE: u32 = 24_000;
const CALL_CONNECTED_WAV: &[u8] = include_bytes!("../../native/iOS/Resources/CallConnected.wav");
/// 20 ms of 24 kHz mono samples per frame sent to the host.
const FRAME: usize = 480;
/// Hold the microphone this long after Tot's audio stops, so its tail is not heard back.
const ECHO_TAIL_MS: u64 = 300;
/// Microphone audio held while Tot speaks, so a barge-in keeps its first words.
const PREROLL: usize = RATE as usize * 400 / 1000;
/// After the caller talks over Tot, drop Tot's audio until the host confirms the flush.
const BARGE_WAIT: Duration = Duration::from_secs(2);
const METER_INTERVAL: Duration = Duration::from_millis(55);
pub const METER_BARS: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Connecting,
    Listening,
    Hearing,
    Waiting,
    Thinking,
    NeedsInput,
    Speaking,
    Closing,
    /// No provider session and the microphone off until Wake.
    Snoozed,
    /// A brief output-only connection speaking a ready result, microphone off.
    Announcing,
}

impl Phase {
    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "connecting" => Self::Connecting,
            "listening" => Self::Listening,
            "hearing" => Self::Hearing,
            "waiting" => Self::Waiting,
            "thinking" => Self::Thinking,
            "needs-input" => Self::NeedsInput,
            "speaking" => Self::Speaking,
            "closing" => Self::Closing,
            "snoozed" => Self::Snoozed,
            "announcing" => Self::Announcing,
            _ => return None,
        })
    }

    pub fn label(self, muted: bool) -> &'static str {
        match self {
            Self::Connecting => "Connecting…",
            Self::Listening if muted => "Muted",
            Self::Listening => "Listening",
            Self::Hearing => "Hearing you",
            Self::Waiting => "Waiting for a reply",
            Self::Thinking => "Tot is working",
            Self::NeedsInput => "Tot needs your input in the chat",
            Self::Speaking => "Tot is speaking",
            Self::Closing => "Ending…",
            Self::Snoozed => "Snoozed · Mic off",
            Self::Announcing => "Speaking a result · Mic off",
        }
    }

    /// Snoozed or announcing: the microphone is off and only Wake or End apply.
    pub fn snoozed(self) -> bool {
        matches!(self, Self::Snoozed | Self::Announcing)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
pub struct CallTurn {
    pub id: String,
    pub caller: String,
    pub tot: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Speaker {
    You,
    Tot,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
pub struct SpokenLine {
    pub id: String,
    pub speaker: Speaker,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub phase: Phase,
    /// Who is speaking (`true` for Tot) and the latest words.
    pub caption: Option<(bool, String)>,
    pub captions: Option<Vec<(bool, String)>>,
    pub notice: Option<String>,
    pub transcript: Vec<CallTurn>,
    pub transcript_lines: Option<Vec<SpokenLine>>,
    pub muted: bool,
    connected_at: Option<Instant>,
    pub elapsed_seconds: Option<u64>,
    pub mic: [u8; METER_BARS],
    pub speaker: [u8; METER_BARS],
    /// Set once the call is over, with the reason when it ended on its own or failed.
    pub ended: Option<Option<String>>,
    /// Snoozed with a verified result waiting to be heard.
    pub ready: bool,
    pub retry_reply: bool,
    pub summarizing: bool,
    pub overview_pending: bool,
}

impl Snapshot {
    fn connecting() -> Self {
        Self {
            phase: Phase::Connecting,
            caption: None,
            captions: None,
            notice: None,
            transcript: Vec::new(),
            transcript_lines: None,
            muted: false,
            connected_at: None,
            elapsed_seconds: None,
            mic: [0; METER_BARS],
            speaker: [0; METER_BARS],
            ended: None,
            ready: false,
            retry_reply: false,
            summarizing: false,
            overview_pending: false,
        }
    }

    fn sample(&mut self, now: Instant, mic: u8, speaker: u8) -> bool {
        let Some(connected_at) = self.connected_at else { return false };
        if self.phase == Phase::Closing {
            return false;
        }
        let seconds = Some(now.duration_since(connected_at).as_secs());
        let mic = if self.muted || self.phase.snoozed() { 0 } else { mic };
        let changed = self.elapsed_seconds != seconds
            || self.mic.iter().any(|&level| level != mic)
            || self.speaker.iter().any(|&level| level != speaker);
        self.elapsed_seconds = seconds;
        self.mic.rotate_left(1);
        self.mic[METER_BARS - 1] = mic;
        self.speaker.rotate_left(1);
        self.speaker[METER_BARS - 1] = speaker;
        changed
    }
}

#[derive(Default)]
struct AudioLevels {
    mic: AtomicU8,
    speaker: AtomicU8,
    /// RMS of the audio last sent to the speaker, as `f32` bits: the echo reference.
    far: AtomicU32,
}

/// How a barge-in moves between the audio threads and the call loop.
const BARGE_IDLE: u8 = 0;
/// The microphone heard the caller over Tot; the call loop hasn't acted yet.
const BARGE_HEARD: u8 = 1;
/// Tot was stopped locally and the host asked to stop; its audio is dropped until it flushes.
const BARGE_SENT: u8 = 2;

/// Tells the caller's voice from Tot's echo on a microphone without echo cancellation.
///
/// It learns how loud Tot's echo arrives while the caller is quiet. A recent speaker-output
/// window covers playback latency, and the microphone needs sustained voiced sound above that
/// echo. Loud transients and broadband noise don't count as speech.
struct BargeIn {
    coupling: f32,
    voiced_ms: f32,
    far: VecDeque<(f32, f32)>,
    window: [i16; BargeIn::WINDOW],
    filled: usize,
    peak_far: f32,
}

impl BargeIn {
    /// Echo is assumed as loud as Tot until learned, so nothing triggers on the first syllable.
    const START_COUPLING: f32 = 1.0;
    /// The caller must be this many times louder than the echo estimate (about 10 dB).
    const MARGIN: f32 = 3.2;
    /// Quieter than this is room noise, whatever the echo.
    const MIN_VOICE: f32 = 0.02;
    const WINDOW_MS: usize = 30;
    const WINDOW: usize = RATE as usize * Self::WINDOW_MS / 1000;
    const SUSTAIN_MS: f32 = 120.;
    /// Speaker output this far back can still be arriving at the microphone.
    const ECHO_WINDOW_MS: f32 = 300.;

    fn new() -> Self {
        Self {
            coupling: Self::START_COUPLING, voiced_ms: 0., far: VecDeque::new(),
            window: [0; Self::WINDOW], filled: 0, peak_far: 0.,
        }
    }

    fn reset(&mut self) {
        self.voiced_ms = 0.;
        self.far.clear();
        self.filled = 0;
        self.peak_far = 0.;
    }

    /// Analyze fixed windows, independent of the audio driver's callback size.
    fn observe(&mut self, samples: impl IntoIterator<Item = i16>, far: f32) -> bool {
        for sample in samples {
            self.peak_far = self.peak_far.max(far);
            self.window[self.filled] = sample;
            self.filled += 1;
            if self.filled == Self::WINDOW {
                self.filled = 0;
                let far = std::mem::take(&mut self.peak_far);
                if self.observe_window(far) {
                    return true;
                }
            }
        }
        false
    }

    fn observe_window(&mut self, far: f32) -> bool {
        let ms = Self::WINDOW_MS as f32;
        self.far.push_back((far, ms));
        let mut span = 0.;
        let mut keep = 0;
        for &(_, d) in self.far.iter().rev() {
            if span >= Self::ECHO_WINDOW_MS { break; }
            span += d;
            keep += 1;
        }
        while self.far.len() > keep { self.far.pop_front(); }
        let reference = self.far.iter().fold(0.0_f32, |m, &(f, _)| m.max(f));
        let threshold = (self.coupling * reference * Self::MARGIN).max(Self::MIN_VOICE);
        let mic = (self.window.iter().map(|&s| (s as f32).powi(2)).sum::<f32>()
            / Self::WINDOW as f32).sqrt() / 32768.;
        if mic > threshold && has_voicing(&self.window) {
            self.voiced_ms += ms;
        } else {
            // Short consonants don't restart the count, but unrelated sounds can't build it up.
            self.voiced_ms = (self.voiced_ms - ms).max(0.);
            if mic <= threshold && reference > 0.005 {
                let ratio = mic / reference;
                // Fall quickly to a quieter echo, rise slowly so a soft voice can't teach it.
                self.coupling = if ratio < self.coupling {
                    ratio.max(self.coupling * 0.97_f32.powf(ms / 10.))
                } else {
                    self.coupling + (ratio - self.coupling) * (1. - 0.95_f32.powf(ms / 10.))
                };
            }
        }
        self.voiced_ms >= Self::SUSTAIN_MS
    }
}

/// Check for repeated cycles at speech pitch. Averaging down to 8 kHz keeps this cheap and
/// a mild high-pass discounts low room rumble. This is a voiced-speech cue, not a recognizer.
fn has_voicing(samples: &[i16; BargeIn::WINDOW]) -> bool {
    let mut band = [0.; BargeIn::WINDOW / 3];
    let mut previous = 0.;
    for (i, triple) in samples.as_chunks::<3>().0.iter().enumerate() {
        let level = (triple[0] as f32 + triple[1] as f32 + triple[2] as f32) / 3.;
        band[i] = level - previous * 0.75;
        previous = level;
    }
    // 8 kHz / lag gives a pitch range of about 75–400 Hz.
    (20..=106).any(|lag| {
        let (mut dot, mut before, mut after) = (0., 0., 0.);
        for (&a, &b) in band.iter().zip(&band[lag..]) {
            dot += a * b;
            before += a * a;
            after += b * b;
        }
        dot > 0. && dot * dot > 0.49 * before * after
    })
}

pub(crate) fn peak_level(peak: f32) -> u8 {
    ((peak - 0.008).max(0.).sqrt() * 165.).min(100.) as u8
}

enum Command {
    Mute(bool),
    Wake,
    RetryReply,
    End,
}

pub struct VoiceCall {
    shared: Arc<Mutex<Snapshot>>,
    commands: Sender<Command>,
}

impl VoiceCall {
    #[cfg(test)]
    pub(crate) fn connecting_fixture() -> Self {
        Self {
            shared: Arc::new(Mutex::new(Snapshot::connecting())),
            commands: channel().0,
        }
    }

    #[cfg(test)]
    pub(crate) fn connected_fixture() -> Self {
        let now = Instant::now();
        let mut state = Snapshot::connecting();
        state.connected_at = Some(now);
        state.phase = Phase::Speaking;
        state.speaker = [
            0, 6, 18, 34, 52, 68, 44, 24, 14, 38, 62, 76, 54, 30, 16, 42, 58, 36, 14, 0,
        ];
        state.elapsed_seconds = Some(0);
        Self {
            shared: Arc::new(Mutex::new(state)),
            commands: channel().0,
        }
    }

    pub fn start(host: Host, wake: Option<rune::Waker>, project_id: Option<String>) -> Self {
        let shared = Arc::new(Mutex::new(Snapshot::connecting()));
        let (commands, inbox) = channel();
        let state = shared.clone();
        std::thread::Builder::new()
            .name("tot-voice".into())
            .spawn(move || {
                let notify = || {
                    if let Some(wake) = &wake {
                        wake();
                    }
                };
                let reason = run(&host, &state, &inbox, &notify, project_id.as_deref()).err();
                if let Ok(mut snapshot) = state.lock() {
                    snapshot.ended = Some(reason);
                }
                notify();
            })
            .ok();
        Self { shared, commands }
    }

    pub fn snapshot(&self) -> Snapshot {
        self.shared.lock().map(|s| s.clone()).unwrap_or(Snapshot {
            phase: Phase::Closing,
            ended: Some(Some("Voice stopped unexpectedly.".into())),
            ..Snapshot::connecting()
        })
    }

    pub fn set_muted(&self, muted: bool) {
        if let Ok(mut snapshot) = self.shared.lock() {
            snapshot.muted = muted;
            if muted {
                snapshot.mic.fill(0);
            }
        }
        let _ = self.commands.send(Command::Mute(muted));
    }

    /// Closes the host's provider session and turns the microphone off.
    /// Reconnects the existing call.
    pub fn wake(&self) {
        if let Ok(mut snapshot) = self.shared.lock() {
            snapshot.phase = Phase::Connecting;
        }
        let _ = self.commands.send(Command::Wake);
    }

    pub fn retry_reply(&self) {
        let _ = self.commands.send(Command::RetryReply);
    }

    #[cfg(test)]
    pub(crate) fn finish_fixture(&self, event: Value) {
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.ended = apply(&mut snapshot, &event, Instant::now());
    }

    pub fn end(&self) {
        if let Ok(mut snapshot) = self.shared.lock() {
            snapshot.phase = Phase::Closing;
        }
        let _ = self.commands.send(Command::End);
    }
}

impl Drop for VoiceCall {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::End);
    }
}

/// Microphone capture and speaker playback, held on the call's own thread.
struct Audio {
    input: cpal::Stream,
    capturing: bool,
    _output: cpal::Stream,
    frames: Receiver<Vec<i16>>,
    playback: Arc<Mutex<VecDeque<f32>>>,
    output_rate: u32,
    to_output: Resampler,
    muted: Arc<AtomicBool>,
    levels: Arc<AudioLevels>,
    barge: Arc<AtomicU8>,
    last_played: Arc<AtomicU64>,
    failed: Arc<Mutex<Option<String>>>,
}

#[cfg(target_os = "macos")]
const MAC_MIC_ACCESS: &str =
    "Allow microphone access for Tot in System Settings › Privacy & Security › Microphone, then try again.";

/// Core Audio can play a stream of silence when macOS has not granted recording access.
#[cfg(target_os = "macos")]
pub(crate) fn authorize_microphone(cancelled: impl Fn() -> bool) -> Result<bool, String> {
    use objc2::{class, msg_send, rc::Retained, runtime::{AnyObject, Bool}};
    use objc2_foundation::NSString;

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVMediaTypeAudio: *const NSString;
    }
    objc2::rc::autoreleasepool(|_| {
        let audio = unsafe { &*AVMediaTypeAudio };
        let status: isize = unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: audio] };
        match status {
            3 => return Ok(true), // AVAuthorizationStatusAuthorized
            0 => {} // AVAuthorizationStatusNotDetermined
            _ => return Err(MAC_MIC_ACCESS.into()),
        }

        // A bare development binary may not have a bundle usage string. Calling the
        // permission API without one raises an Obj-C exception, so report it in the UI.
        let bundle: Retained<AnyObject> = unsafe { msg_send![class!(NSBundle), mainBundle] };
        let usage: Option<Retained<AnyObject>> = unsafe {
            msg_send![&*bundle, objectForInfoDictionaryKey: &*NSString::from_str("NSMicrophoneUsageDescription")]
        };
        if usage.is_none() {
            return Err("This build cannot request microphone access. Open the packaged Tot app.".into());
        }
        let (send, reply) = channel();
        let completion = block2::RcBlock::new(move |granted: Bool| {
            let _ = send.send(granted.as_bool());
        });
        let _: () = unsafe {
            msg_send![class!(AVCaptureDevice), requestAccessForMediaType: audio, completionHandler: &*completion]
        };
        loop {
            if cancelled() {
                return Ok(false);
            }
            match reply.recv_timeout(Duration::from_millis(100)) {
                Ok(true) => return Ok(true),
                Ok(false) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err(MAC_MIC_ACCESS.into()),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    })
}

pub(crate) fn microphone_error(error: cpal::Error) -> String {
    match error.kind() {
        #[cfg(target_os = "macos")]
        cpal::ErrorKind::PermissionDenied => MAC_MIC_ACCESS.into(),
        #[cfg(not(target_os = "macos"))]
        cpal::ErrorKind::PermissionDenied =>
            "Tot isn’t allowed to use the microphone. Check your system’s audio permissions, then try again.".into(),
        cpal::ErrorKind::DeviceBusy => "Another app is using the microphone. Close it, then try again.".into(),
        _ => "Tot couldn’t open the microphone. Check your audio input, then try again.".into(),
    }
}

fn call_stream_config(device: &cpal::SupportedStreamConfig, host: cpal::HostId) -> cpal::StreamConfig {
    let buffer_size = match host {
        // The server default can queue seconds of silence ahead of the first reply.
        #[cfg(target_os = "linux")]
        cpal::HostId::PulseAudio => cpal::BufferSize::Fixed((device.sample_rate() / 50).max(1)),
        _ => cpal::BufferSize::Default,
    };
    cpal::StreamConfig { buffer_size, ..device.config() }
}

impl Audio {
    fn open() -> Result<Self, String> {
        let system = cpal::default_host();

        let muted = Arc::new(AtomicBool::new(false));
        let failed = Arc::new(Mutex::new(None));
        let clock = Instant::now();
        let last_played = Arc::new(AtomicU64::new(0));
        let playback = Arc::new(Mutex::new(VecDeque::new()));
        let levels = Arc::new(AudioLevels::default());
        let barge = Arc::new(AtomicU8::new(BARGE_IDLE));
        let (frames_tx, frames) = channel();
        let output = system.default_output_device().ok_or("No speaker or headphones are available.")?;
        let output_config = output.default_output_config()
            .map_err(|_| "Tot couldn’t open your speaker or headphones.".to_string())?;
        // What the speaker actually played, for the echo canceller.
        let reference = Arc::new(Mutex::new(VecDeque::new()));

        let input_stream = open_microphone(&system, |rate| {
            let mut capture = Capture {
                echo: crate::echo::EchoCanceller::new(RATE, output_config.sample_rate()),
                reference: reference.clone(),
                cleaned: Vec::new(),
                resampler: Resampler::new(rate, RATE),
                pending: Vec::with_capacity(FRAME * 2),
                frames: frames_tx,
                muted: muted.clone(),
                levels: levels.clone(),
                last_played: last_played.clone(),
                clock,
                barge: barge.clone(),
                detector: BargeIn::new(),
                preroll: VecDeque::with_capacity(PREROLL),
                rumble: RumbleFilter::new(),
            };
            move |mono: &mut [f32]| capture.push(mono)
        }, {
            let failed = failed.clone();
            move |error: cpal::Error| {
                if !matches!(error.kind(), cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied)
                    && let Ok(mut slot) = failed.lock() {
                    slot.get_or_insert_with(|| "The microphone stopped working. Start voice again.".into());
                }
            }
        })?;
        let output_stream_config = call_stream_config(&output_config, system.id());
        let play = Playback {
            reference_capacity: crate::echo::render_capacity(output_config.sample_rate()),
            reference,
            channels: output_config.channels().max(1) as usize,
            queue: playback.clone(),
            levels: levels.clone(),
            last_played: last_played.clone(),
            clock,
        };
        let output_stream = match output_config.sample_format() {
            SampleFormat::F32 => build_output::<f32>(&output, output_stream_config, play, failed.clone()),
            SampleFormat::U8 => build_output::<u8>(&output, output_stream_config, play, failed.clone()),
            SampleFormat::I16 => build_output::<i16>(&output, output_stream_config, play, failed.clone()),
            SampleFormat::I24 => build_output::<cpal::I24>(&output, output_stream_config, play, failed.clone()),
            SampleFormat::U16 => build_output::<u16>(&output, output_stream_config, play, failed.clone()),
            SampleFormat::I32 => build_output::<i32>(&output, output_stream_config, play, failed.clone()),
            _ => return Err("This speaker’s audio format isn’t supported.".into()),
        }?;
        input_stream.play().map_err(microphone_error)?;
        output_stream.play().map_err(|_| "Tot couldn’t start audio playback.".to_string())?;
        Ok(Self {
            input: input_stream,
            capturing: true,
            _output: output_stream,
            frames,
            playback,
            output_rate: output_config.sample_rate(),
            to_output: Resampler::new(RATE, output_config.sample_rate()),
            muted,
            levels,
            barge,
            last_played,
            failed,
        })
    }

    fn play(&mut self, pcm: &[u8]) {
        let samples: Vec<f32> = pcm.as_chunks::<2>().0.iter()
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let mut out = Vec::with_capacity(samples.len() * self.output_rate as usize / RATE as usize + 2);
        self.to_output.process(&samples, &mut out);
        if let Ok(mut queue) = self.playback.lock() {
            // Two minutes of queued speech is far beyond any reply; drop the excess.
            let room = (self.output_rate as usize * 120).saturating_sub(queue.len());
            queue.extend(out.into_iter().take(room));
        }
    }

    /// Stops or restarts microphone capture. Audio captured before a stop is discarded.
    fn capture(&mut self, on: bool) -> Result<(), String> {
        if on == self.capturing {
            return Ok(());
        }
        self.capturing = on;
        self.barge.store(BARGE_IDLE, Ordering::Relaxed);
        self.levels.mic.store(0, Ordering::Relaxed);
        if on {
            self.frames.try_iter().for_each(drop);
            self.input.play().map_err(microphone_error)
        } else {
            let _ = self.input.pause();
            self.frames.try_iter().for_each(drop);
            Ok(())
        }
    }

    fn flush(&mut self) {
        if let Ok(mut queue) = self.playback.lock() {
            queue.clear();
        }
        self.levels.far.store(0, Ordering::Relaxed);
        // Nothing more is coming out of the speaker, so the microphone opens now.
        self.last_played.store(0, Ordering::Relaxed);
    }
}

struct Capture {
    /// Removes Tot's voice heard back through the speakers; `None` runs without it.
    echo: Option<crate::echo::EchoCanceller>,
    reference: Arc<Mutex<VecDeque<f32>>>,
    cleaned: Vec<f32>,
    resampler: Resampler,
    pending: Vec<i16>,
    frames: Sender<Vec<i16>>,
    muted: Arc<AtomicBool>,
    levels: Arc<AudioLevels>,
    last_played: Arc<AtomicU64>,
    clock: Instant,
    barge: Arc<AtomicU8>,
    detector: BargeIn,
    /// The latest microphone audio held back while Tot plays, at 24 kHz.
    preroll: VecDeque<i16>,
    rumble: RumbleFilter,
}

struct RumbleFilter {
    b0: f64,
    a1: f64,
    a2: f64,
    delay: [f64; 2],
}

impl RumbleFilter {
    fn new() -> Self {
        // 80 Hz Butterworth high-pass at the wire rate, below most voiced speech.
        let (sin, cos) = (std::f64::consts::TAU * 80. / f64::from(RATE)).sin_cos();
        let alpha = sin * std::f64::consts::FRAC_1_SQRT_2;
        let norm = 1. + alpha;
        Self { b0: (1. + cos) / (2. * norm), a1: -2. * cos / norm,
            a2: (1. - alpha) / norm, delay: [0.; 2] }
    }

    fn sample(&mut self, pcm: i16) -> i16 {
        let input = f64::from(pcm) * self.b0;
        let out = input + self.delay[0];
        self.delay = [-2. * input - self.a1 * out + self.delay[1], input - self.a2 * out];
        out as i16
    }
}

impl Capture {
    fn push(&mut self, mono: &mut [f32]) {
        let last = self.last_played.load(Ordering::Relaxed);
        let since = (self.clock.elapsed().as_millis() as u64).saturating_sub(last);
        let muted = self.muted.load(Ordering::Relaxed);
        if muted {
            // Keep the provider's end-of-speech detector moving without sending microphone audio.
            mono.fill(0.);
            self.pending.fill(0);
            self.preroll.clear();
            self.detector.reset();
            self.rumble.delay = [0.; 2];
        }
        let mut out = Vec::with_capacity(mono.len());
        self.resampler.process(mono, &mut out);
        if !muted && let Some(echo) = &mut self.echo {
            self.cleaned.clear();
            echo.process(&self.reference, &out, &mut self.cleaned);
            std::mem::swap(&mut out, &mut self.cleaned);
        } else if let Ok(mut reference) = self.reference.lock() {
            // Muted: nothing to clean, so the speaker reference isn't needed.
            reference.clear();
        }
        let pcm = out.iter().map(|v| if muted { 0 } else { (v.clamp(-1.0, 1.0) * 32767.0) as i16 });
        // Realtime can hear overlap directly once AEC has removed playback.
        // Gate only unprocessed microphones to avoid feeding Tot its own reply.
        let held = self.echo.is_none() && !muted && last != 0 && since < ECHO_TAIL_MS
            && self.barge.load(Ordering::Relaxed) == BARGE_IDLE;
        if held {
            // Tot is audible: keep the audio back from the host, and listen for the caller.
            self.preroll.extend(pcm.clone());
            let excess = self.preroll.len().saturating_sub(PREROLL);
            self.preroll.drain(..excess);
            let far = f32::from_bits(self.levels.far.load(Ordering::Relaxed));
            if !self.detector.observe(pcm, far) {
                // The provider still needs elapsed audio time to detect the end of speech.
                self.rumble.delay = [0.; 2];
                self.pending.fill(0);
                self.pending.resize(self.pending.len() + out.len(), 0);
                self.send_frames();
                return;
            }
            self.detector.reset();
            self.barge.store(BARGE_HEARD, Ordering::Relaxed);
            self.pending.extend(self.preroll.drain(..));
        } else {
            self.preroll.clear();
            self.detector.reset();
            self.pending.extend(pcm);
        }
        self.send_frames();
    }

    fn send_frames(&mut self) {
        while self.pending.len() >= FRAME {
            let rest = self.pending.split_off(FRAME);
            let mut frame = std::mem::replace(&mut self.pending, rest);
            let mut peak = 0;
            for sample in &mut frame {
                *sample = self.rumble.sample(*sample);
                peak = peak.max(sample.unsigned_abs());
            }
            self.levels.mic.fetch_max(peak_level(f32::from(peak) / 32_768.), Ordering::Relaxed);
            let _ = self.frames.send(frame);
        }
    }
}

struct Playback {
    /// Mono copy of everything played, silence included, for the echo canceller.
    reference: Arc<Mutex<VecDeque<f32>>>,
    reference_capacity: usize,
    channels: usize,
    queue: Arc<Mutex<VecDeque<f32>>>,
    levels: Arc<AudioLevels>,
    last_played: Arc<AtomicU64>,
    clock: Instant,
}

pub(crate) fn open_microphone<F>(
    system: &cpal::Host, capture: impl FnOnce(u32) -> F,
    failed: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where F: FnMut(&mut [f32]) + Send + 'static {
    let device = system.default_input_device().ok_or("No microphone is available.")?;
    let supported = device.default_input_config().map_err(microphone_error)?;
    let config = call_stream_config(&supported, system.id());
    let channels = supported.channels().max(1) as usize;
    let capture = capture(supported.sample_rate());
    match supported.sample_format() {
        SampleFormat::F32 => build_input::<f32>(&device, config, channels, capture, failed),
        SampleFormat::U8 => build_input::<u8>(&device, config, channels, capture, failed),
        SampleFormat::I16 => build_input::<i16>(&device, config, channels, capture, failed),
        SampleFormat::I24 => build_input::<cpal::I24>(&device, config, channels, capture, failed),
        SampleFormat::U16 => build_input::<u16>(&device, config, channels, capture, failed),
        SampleFormat::I32 => build_input::<i32>(&device, config, channels, capture, failed),
        _ => Err("This microphone’s audio format isn’t supported.".into()),
    }
}

fn build_input<T>(
    device: &cpal::Device, config: cpal::StreamConfig, channels: usize,
    mut capture: impl FnMut(&mut [f32]) + Send + 'static,
    failed: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where T: SizedSample + Send + 'static, f32: FromSample<T> {
    let mut mono = Vec::new();
    device.build_input_stream::<T, _, _>(config, move |data: &[T], _| {
        mono.clear();
        mono.extend(data.chunks(channels)
            .map(|frame| frame.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / frame.len() as f32));
        capture(&mut mono);
    }, failed, None).map_err(microphone_error)
}

fn build_output<T>(device: &cpal::Device, config: cpal::StreamConfig, play: Playback,
    failed: Arc<Mutex<Option<String>>>) -> Result<cpal::Stream, String>
where T: SizedSample + FromSample<f32> + Send + 'static {
    device.build_output_stream::<T, _, _>(config, move |data: &mut [T], _| {
        let mut queue = play.queue.lock().ok();
        let mut played = false;
        let mut peak = 0.0_f32;
        let mut energy = 0.0_f32;
        let mut count = 0usize;
        let mut reference = play.reference.lock().ok();
        for frame in data.chunks_mut(play.channels) {
            let value = queue.as_mut().and_then(|q| q.pop_front());
            played |= value.is_some();
            let value = value.unwrap_or(0.0);
            if let Some(reference) = reference.as_mut() { reference.push_back(value); }
            peak = peak.max(value.abs());
            energy += value * value;
            count += 1;
            let sample = T::from_sample_(value);
            frame.iter_mut().for_each(|slot| *slot = sample);
        }
        if let Some(reference) = reference.as_mut() {
            let excess = reference.len().saturating_sub(play.reference_capacity);
            reference.drain(..excess);
        }
        drop(reference);
        let far = if count == 0 { 0. } else { (energy / count as f32).sqrt() };
        play.levels.far.store(far.to_bits(), Ordering::Relaxed);
        if played {
            play.last_played.store((play.clock.elapsed().as_millis() as u64).max(1), Ordering::Relaxed);
            play.levels.speaker.fetch_max(peak_level(peak), Ordering::Relaxed);
        }
    }, move |error| {
        if !matches!(error.kind(), cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied)
            && let Ok(mut slot) = failed.lock() {
            slot.get_or_insert_with(|| "Audio playback stopped. Start voice again.".into());
        }
    }, None).map_err(|_| "Tot couldn’t open your speaker or headphones.".to_string())
}

/// Streaming linear-interpolation resampler for mono audio.
pub(crate) struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    pub(crate) fn new(from: u32, to: u32) -> Self {
        Self { step: from.max(1) as f64 / to.max(1) as f64, pos: 0.0, last: 0.0 }
    }

    pub(crate) fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let n = input.len();
        if n == 0 {
            return;
        }
        let at = |i: isize| if i < 0 { self.last } else { input[i as usize] };
        while self.pos < (n - 1) as f64 {
            let i = self.pos.floor() as isize;
            let (a, b) = (at(i), at(i + 1));
            out.push(a + (b - a) * (self.pos - i as f64) as f32);
            self.pos += self.step;
        }
        self.pos -= n as f64;
        self.last = input[n - 1];
    }
}

type Socket = tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

fn connect(url: &reqwest::Url, ticket: &str) -> Result<Socket, String> {
    const LOST: &str = "Couldn’t reach the Tot host for voice. Check the connection and try again.";
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "wss" || (url.scheme() == "ws" && local))
        || ticket.len() != 43
        || !ticket.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err("The Tot host returned an invalid voice ticket.".into());
    }
    let host = url.host_str().ok_or(LOST)?.trim_matches(['[', ']']);
    let port = url.port_or_known_default().ok_or(LOST)?;
    let timeout = Duration::from_secs(5);
    let tcp = (host, port).to_socket_addrs().map_err(|_| LOST)?.take(8)
        .filter(|addr| url.scheme() == "wss" || addr.ip().is_loopback())
        .find_map(|addr| TcpStream::connect_timeout(&addr, timeout).ok())
        .ok_or(LOST)?;
    tcp.set_read_timeout(Some(timeout)).and_then(|_| tcp.set_write_timeout(Some(timeout))).map_err(|_| LOST)?;
    let _ = tcp.set_nodelay(true);
    let mut request = url.as_str().into_client_request().map_err(|_| LOST)?;
    request.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL,
        format!("{PROTOCOL}, ticket.{ticket}").parse().map_err(|_| LOST)?);
    let (socket, response) = tungstenite::client_tls(request, tcp).map_err(|_| LOST)?;
    if response.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()) != Some(PROTOCOL) {
        return Err(LOST.into());
    }
    let tcp = match socket.get_ref() {
        tungstenite::stream::MaybeTlsStream::Plain(stream) => stream,
        tungstenite::stream::MaybeTlsStream::NativeTls(stream) => stream.get_ref(),
        _ => return Err(LOST.into()),
    };
    tcp.set_read_timeout(Some(Duration::from_millis(15))).map_err(|_| LOST)?;
    Ok(socket)
}

/// Applies one host state message. Returns the end reason once the host ends the call.
fn apply(snapshot: &mut Snapshot, event: &Value, now: Instant) -> Option<Option<String>> {
    match event["type"].as_str() {
        Some("state") => {
            if let Some(phase) = event["phase"].as_str().and_then(Phase::parse)
                && snapshot.phase != Phase::Closing
            {
                snapshot.phase = phase;
                if !matches!(phase, Phase::Connecting | Phase::Closing)
                    && snapshot.connected_at.is_none()
                {
                    snapshot.connected_at = Some(now);
                    snapshot.elapsed_seconds = Some(0);
                }
            }
            snapshot.caption = event["caption"]["text"].as_str()
                .filter(|text| !text.trim().is_empty())
                .map(|text| (event["caption"]["speaker"] == "tot", text.to_owned()));
            snapshot.captions = event["captions"].as_array().map(|captions| captions.iter().take(2)
                .filter_map(|caption| Some((caption["speaker"].as_str()? == "tot", caption["text"].as_str()?.to_owned())))
                .collect());
            snapshot.notice = event["notice"].as_str().map(str::to_owned);
            snapshot.ready = event["ready"] == true;
            snapshot.retry_reply = event["retryReply"] == true;
            None
        }
        Some("transcript-lines") => {
            if let Ok(lines) = serde_json::from_value::<Vec<SpokenLine>>(event["lines"].clone())
                && lines.len() <= 40
                && lines.iter().map(|line| &line.id).collect::<std::collections::HashSet<_>>().len() == lines.len()
            {
                snapshot.transcript_lines = Some(lines);
            }
            None
        }
        Some("transcript") => {
            if let Ok(turns) = serde_json::from_value::<Vec<CallTurn>>(event["turns"].clone())
                && turns.len() <= 20
            {
                snapshot.transcript = turns;
            }
            None
        }
        Some("ended") => {
            let reason = event["reason"].as_str();
            let legacy_pending = snapshot.summarizing
                && reason == Some("Tot is still finishing the overview. Check Main for the result.");
            snapshot.overview_pending = event["overviewPending"] == true || legacy_pending;
            Some(reason.filter(|_| !legacy_pending).map(str::to_owned))
        }
        Some("summarizing") => {
            snapshot.phase = Phase::Closing;
            snapshot.summarizing = true;
            snapshot.captions = Some(Vec::new());
            snapshot.caption = None;
            snapshot.notice = None;
            None
        }
        _ => None,
    }
}

fn run(host: &Host, state: &Mutex<Snapshot>, commands: &Receiver<Command>, notify: &dyn Fn(), project_id: Option<&str>)
    -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if !authorize_microphone(|| state.lock().is_ok_and(|s| s.phase == Phase::Closing))? { return Ok(()); }
    if state.lock().is_ok_and(|snapshot| snapshot.phase == Phase::Closing) { return Ok(()); }
    let mut audio = Audio::open()?;
    let (url, ticket) = host.voice_ticket(project_id)?;
    let mut socket = connect(&url, &ticket)?;
    socket.send(Message::text(r#"{"type":"snooze-capable","announce":true}"#)).map_err(|_| lost())?;
    let mut live_turns = false;
    let mut ending: Option<Instant> = None;
    let mut barged_at: Option<Instant> = None;
    let mut next_meter = Instant::now();
    loop {
        loop {
            match commands.try_recv() {
                Ok(Command::Mute(muted)) => audio.muted.store(muted, Ordering::Relaxed),
                Ok(Command::Wake) => socket.send(Message::text(r#"{"type":"wake"}"#)).map_err(|_| lost())?,
                Ok(Command::RetryReply) => socket.send(Message::text(r#"{"type":"retry-reply"}"#)).map_err(|_| lost())?,
                Ok(Command::End) | Err(TryRecvError::Disconnected) => {
                    if ending.is_none() {
                        ending = Some(Instant::now());
                        audio.muted.store(true, Ordering::Relaxed);
                        audio.flush();
                        audio.capture(false)?;
                        socket.send(Message::text(json!({"type": "end", "backgroundOverview": true}).to_string())).map_err(|_| lost())?;
                    }
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        if ending.is_some_and(|at| at.elapsed() > Duration::from_secs(68)) {
            let _ = socket.close(None);
            return Err("Couldn’t confirm the overview. Check Main for the result.".into());
        }
        let now = Instant::now();
        if now >= next_meter {
            next_meter = now + METER_INTERVAL;
            let mic = audio.levels.mic.swap(0, Ordering::Relaxed);
            let speaker = audio.levels.speaker.swap(0, Ordering::Relaxed);
            if state.lock().is_ok_and(|mut snapshot| snapshot.sample(now, mic, speaker)) {
                notify();
            }
        }
        if ending.is_none() && let Some(reason) = audio.failed.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = socket.send(Message::text(json!({"type": "end", "interrupted": true}).to_string()));
            let _ = socket.close(None);
            return Err(reason);
        }
        let muted = audio.muted.load(Ordering::Relaxed);
        if muted {
            let _ = audio.barge.compare_exchange(BARGE_HEARD, BARGE_IDLE, Ordering::Relaxed, Ordering::Relaxed);
        } else if audio.barge.load(Ordering::Relaxed) == BARGE_HEARD && ending.is_none() {
            // Older hosts can ask Rune to wait for their confirmed speech interrupt.
            if stops_tot_locally(live_turns) {
                audio.flush();
            }
            audio.barge.store(BARGE_SENT, Ordering::Relaxed);
            barged_at = Some(Instant::now());
            socket.send(Message::text(json!({"type": "interrupt", "by": "speech"}).to_string())).map_err(|_| lost())?;
        }
        if barged_at.is_some_and(|at| at.elapsed() > BARGE_WAIT) {
            barged_at = None;
            audio.barge.store(BARGE_IDLE, Ordering::Relaxed);
        }
        for mut frame in audio.frames.try_iter().take(16) {
            if ending.is_some() || !audio.capturing { continue; }
            if muted { frame.fill(0); }
            let bytes: Vec<u8> = frame.iter().flat_map(|s| s.to_le_bytes()).collect();
            socket.send(Message::binary(bytes)).map_err(|_| lost())?;
        }
        match socket.read() {
            Ok(Message::Binary(_)) if ending.is_some() => {}
            // With Realtime, Tot's audio already in flight when the caller cut in is dropped.
            Ok(Message::Binary(_)) if barged_at.is_some() && stops_tot_locally(live_turns) => {}
            Ok(Message::Binary(pcm)) => audio.play(&pcm),
            Ok(Message::Text(text)) => {
                let Ok(event) = serde_json::from_str::<Value>(&text) else { continue };
                if event["type"] == "turns" {
                    live_turns = event["owner"] == "live";
                }
                if event["type"] == "mic" {
                    if ending.is_none() { audio.capture(event["on"] != false)?; }
                    continue;
                }
                if event["type"] == "flush" {
                    audio.flush();
                    if barged_at.take().is_some() {
                        audio.barge.store(BARGE_IDLE, Ordering::Relaxed);
                    }
                    continue;
                }
                let (ended, just_connected) = state.lock().ok().map(|mut snapshot| {
                    let was_connected = snapshot.connected_at.is_some();
                    let ended = apply(&mut snapshot, &event, Instant::now());
                    (ended, !was_connected && snapshot.connected_at.is_some()
                        && snapshot.phase != Phase::Snoozed)
                }).unwrap_or_default();
                if just_connected && ending.is_none() {
                    // The bundled 24 kHz mono PCM WAV has a fixed 44-byte RIFF header.
                    audio.play(&CALL_CONNECTED_WAV[44..]);
                }
                notify();
                if let Some(reason) = ended {
                    let _ = socket.close(None);
                    return reason.map_or(Ok(()), Err);
                }
            }
            Ok(Message::Close(_)) | Err(Error::ConnectionClosed | Error::AlreadyClosed) => {
                return Err(lost());
            }
            Ok(_) => {}
            Err(Error::Io(e)) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
            Err(_) => return Err(lost()),
        }
    }
}

/// Legacy hosts own turns and need to confirm the local speech cue before Rune stops playback.
fn stops_tot_locally(live_turns: bool) -> bool {
    !live_turns
}

fn lost() -> String {
    "Voice lost its connection to the Tot host. Your chat is unaffected.".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn pulse_voice_uses_short_device_buffers() {
        let device = cpal::SupportedStreamConfig::new(
            2, 48_000, cpal::SupportedBufferSize::Unknown, SampleFormat::I24,
        );
        assert_eq!(call_stream_config(&device, cpal::HostId::PulseAudio).buffer_size,
            cpal::BufferSize::Fixed(960));
        assert_eq!(call_stream_config(&device, cpal::HostId::Alsa).buffer_size,
            cpal::BufferSize::Default);
    }

    /// Deterministic noise in -1..1.
    struct Noise(u64);
    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((self.0 >> 40) as f32 / (1u64 << 24) as f32) * 2. - 1.
        }
    }

    /// Tot's speech level for 10 ms block `i`: syllables between 0.05 and 0.3 RMS with pauses.
    fn tot_level(i: usize) -> f32 {
        let syllable = (i / 18) % 7;
        if syllable == 6 { 0.004 } else { 0.05 + 0.25 * ((i * 37 % 11) as f32 / 10.) }
    }

    fn voiced(sample: usize, pitch: f32) -> f32 {
        let phase = sample as f32 * pitch * std::f32::consts::TAU / RATE as f32;
        phase.sin() + (phase * 2.).sin() * 0.5 + (phase * 3.).sin() * 0.3
    }

    /// Each callback is 10 ms. Speaker echo reaches the microphone 60 ms late.
    fn run_blocks(seconds: f32, echo: f32, mut caller: impl FnMut(usize, usize) -> f32) -> Option<usize> {
        let mut detector = BargeIn::new();
        let mut noise = Noise(7);
        let blocks = (seconds * 100.) as usize;
        (0..blocks).find(|&i| {
            let heard = echo * tot_level(i.saturating_sub(6));
            let mic = (0..240).map(|offset| {
                let sample = i * 240 + offset;
                let level = heard * voiced(sample, 175.) + caller(i, sample) + 0.004 * noise.next();
                (level.clamp(-1., 1.) * 32767.) as i16
            });
            detector.observe(mic, tot_level(i))
        })
    }

    #[test]
    fn legacy_host_turn_ownership_waits_for_host_confirmation() {
        assert!(!stops_tot_locally(true));
        assert!(stops_tot_locally(false), "Realtime stops playback locally");
    }

    #[test]
    fn a_snoozed_call_shows_mic_off_and_a_ready_result() {
        let mut snapshot = Snapshot::connecting();
        let now = Instant::now();
        apply(&mut snapshot, &json!({"type": "state", "phase": "listening", "caption": null, "notice": null}), now);
        apply(&mut snapshot, &json!({"type": "state", "phase": "snoozed", "caption": null, "notice": null, "ready": true}), now);
        assert_eq!(snapshot.phase, Phase::Snoozed);
        assert!(snapshot.ready && snapshot.phase.snoozed());
        assert_eq!(snapshot.phase.label(false), "Snoozed · Mic off");
        assert!(!snapshot.sample(now + Duration::from_secs(1), 80, 0) || snapshot.mic.iter().all(|&level| level == 0),
            "a snoozed call never meters the microphone");
        apply(&mut snapshot, &json!({"type": "state", "phase": "announcing", "caption": null, "notice": null}), now);
        assert_eq!(snapshot.phase.label(false), "Speaking a result · Mic off");
        assert!(!snapshot.ready);
    }

    #[test]
    fn barge_in_ignores_tot_echo_and_room_noise() {
        for echo in [0.0, 0.05, 0.15, 0.3] {
            assert_eq!(run_blocks(8., echo, |_, _| 0.), None, "echo {echo} alone never interrupts Tot");
        }
        assert_eq!(run_blocks(8., 0.0, |_, _| 0.012), None, "a quiet room never interrupts Tot");
    }

    #[test]
    fn barge_in_rejects_loud_noise_and_repeated_taps() {
        let mut noise = Noise(29);
        assert_eq!(run_blocks(5., 0., |_, _| 0.12 * noise.next()), None);
        let mut noise = Noise(31);
        assert_eq!(run_blocks(5., 0.05, |i, _| if i % 8 < 2 { 0.72 * noise.next() } else { 0. }), None);
    }

    #[test]
    fn barge_in_hears_sustained_speech_without_waiting_for_a_full_turn() {
        // Headphones and laptop speakers with different voices. The caller starts at 3 s.
        for (echo, voice, pitch) in [(0.0, 0.05, 95.), (0.05, 0.12, 150.), (0.15, 0.3, 270.)] {
            let at = run_blocks(6., echo, |i, sample| if i >= 300 { voice * voiced(sample, pitch) } else { 0. })
                .unwrap_or_else(|| panic!("echo {echo}: a {voice} RMS voice was never heard"));
            assert!((311..=324).contains(&at), "echo {echo}: heard at block {at}");
        }
        // Three 30 ms windows of speech fall short of the four needed to interrupt.
        assert_eq!(run_blocks(6., 0.05, |i, sample| if (300..309).contains(&i) { 0.2 * voiced(sample, 150.) } else { 0. }), None);
    }

    #[test]
    fn capture_holds_the_microphone_while_tot_plays_and_releases_it_with_the_first_words() {
        let (frames_tx, frames) = channel();
        let clock = Instant::now();
        let last_played = Arc::new(AtomicU64::new(0));
        let levels = Arc::new(AudioLevels::default());
        let barge = Arc::new(AtomicU8::new(BARGE_IDLE));
        let mut capture = Capture {
            echo: None,
            reference: Arc::new(Mutex::new(VecDeque::new())),
            cleaned: Vec::new(),
            resampler: Resampler::new(RATE, RATE),
            pending: Vec::new(),
            frames: frames_tx,
            muted: Arc::new(AtomicBool::new(false)),
            levels: levels.clone(),
            last_played: last_played.clone(),
            clock,
            barge: barge.clone(),
            detector: BargeIn::new(),
            preroll: VecDeque::new(),
            rumble: RumbleFilter::new(),
        };
        let block = |level: f32, noise: &mut Noise| -> Vec<f32> {
            (0..240).map(|_| level * 1.732 * noise.next()).collect()
        };
        let mut noise = Noise(3);
        let playing = |levels: &AudioLevels, last: &AtomicU64| {
            levels.far.store(0.2_f32.to_bits(), Ordering::Relaxed);
            last.store((clock.elapsed().as_millis() as u64).max(1), Ordering::Relaxed);
        };
        for _ in 0..100 {
            playing(&levels, &last_played);
            capture.push(&mut block(0.02, &mut noise));
        }
        let held: Vec<_> = frames.try_iter().collect();
        let sent_ms = held.len() * FRAME * 1000 / RATE as usize;
        assert!((980..=1000).contains(&sent_ms), "the provider receives {sent_ms} ms of silence after 1 s of capture");
        assert!(held.iter().flatten().all(|&sample| sample == 0));
        assert_eq!(barge.load(Ordering::Relaxed), BARGE_IDLE);
        // The caller talks over Tot.
        let mut blocks = 0;
        while barge.load(Ordering::Relaxed) == BARGE_IDLE {
            playing(&levels, &last_played);
            let mut voice: Vec<f32> = (0..240)
                .map(|offset| 0.2 * voiced(blocks * 240 + offset, 150.)).collect();
            capture.push(&mut voice);
            blocks += 1;
            assert!(blocks < 40, "the caller was never heard");
        }
        let sent: usize = frames.try_iter().map(|frame| frame.len()).sum();
        assert!(sent >= PREROLL - FRAME, "the first words go to the host ({sent} samples)");
        // While the host is asked to stop, the microphone stays open though Tot's tail plays.
        barge.store(BARGE_SENT, Ordering::Relaxed);
        playing(&levels, &last_played);
        for _ in 0..8 {
            capture.push(&mut block(0.2, &mut noise));
        }
        assert!(frames.try_iter().count() >= 1);
    }

    #[test]
    fn muting_sends_only_silence_and_never_interrupts_playback() {
        let (frames_tx, frames) = channel();
        let clock = Instant::now();
        let levels = Arc::new(AudioLevels::default());
        let last_played = Arc::new(AtomicU64::new(1));
        let barge = Arc::new(AtomicU8::new(BARGE_IDLE));
        let mut capture = Capture {
            echo: None,
            reference: Arc::new(Mutex::new(VecDeque::new())),
            cleaned: Vec::new(),
            resampler: Resampler::new(RATE, RATE),
            pending: vec![4000; FRAME / 2],
            frames: frames_tx,
            muted: Arc::new(AtomicBool::new(true)),
            levels: levels.clone(), last_played: last_played.clone(), clock,
            barge: barge.clone(), detector: BargeIn::new(),
            preroll: VecDeque::from(vec![4000; PREROLL]),
            rumble: RumbleFilter::new(),
        };
        for i in 0..60 {
            let mut voice: Vec<f32> = (0..240)
                .map(|offset| 0.3 * voiced(i * 240 + offset, 180.)).collect();
            capture.push(&mut voice);
        }
        let frames: Vec<_> = frames.try_iter().collect();
        assert_eq!(frames.len(), 30, "silence keeps flowing to the host");
        assert!(frames.iter().flatten().all(|&sample| sample == 0));
        assert!(capture.preroll.is_empty());
        assert_eq!(barge.load(Ordering::Relaxed), BARGE_IDLE);
        assert_eq!(last_played.load(Ordering::Relaxed), 1, "mute does not flush playback");
    }

    #[test]
    fn cleaned_microphone_reaches_realtime_while_tot_is_playing() {
        let (frames_tx, frames) = channel();
        let mut capture = Capture {
            echo: Some(crate::echo::EchoCanceller::new(RATE, RATE).unwrap()),
            reference: Arc::new(Mutex::new(VecDeque::new())),
            cleaned: Vec::new(),
            resampler: Resampler::new(RATE, RATE), pending: Vec::new(), frames: frames_tx,
            muted: Arc::new(AtomicBool::new(false)),
            levels: Arc::new(AudioLevels::default()), last_played: Arc::new(AtomicU64::new(1)),
            clock: Instant::now(), barge: Arc::new(AtomicU8::new(BARGE_IDLE)),
            detector: BargeIn::new(), preroll: VecDeque::new(), rumble: RumbleFilter::new(),
        };
        for block in 0..80 {
            capture.last_played.store(capture.clock.elapsed().as_millis() as u64 + 1, Ordering::Relaxed);
            capture.reference.lock().unwrap().extend([0.; 240]);
            let mut pcm: Vec<_> = (0..240).map(|i| 0.08 * voiced(block * 240 + i, 180.)).collect();
            capture.push(&mut pcm);
        }
        assert!(frames.try_iter().flatten().any(|sample| sample.unsigned_abs() > 100));
        assert!(capture.preroll.is_empty());
        assert_eq!(capture.barge.load(Ordering::Relaxed), BARGE_IDLE);
    }

    #[test]
    fn capture_reduces_rumble_without_gating_quiet_voice() {
        let (frames_tx, frames) = channel();
        let mut capture = Capture {
            echo: None,
            reference: Arc::new(Mutex::new(VecDeque::new())),
            cleaned: Vec::new(),
            resampler: Resampler::new(48_000, RATE), pending: Vec::new(), frames: frames_tx,
            muted: Arc::new(AtomicBool::new(false)),
            levels: Arc::new(AudioLevels::default()), last_played: Arc::new(AtomicU64::new(0)),
            clock: Instant::now(), barge: Arc::new(AtomicU8::new(BARGE_IDLE)),
            detector: BargeIn::new(), preroll: VecDeque::new(), rumble: RumbleFilter::new(),
        };
        for block in 0..200 {
            let mut pcm: Vec<_> = (0..480).map(|offset| {
                let seconds = (block * 480 + offset) as f64 / 48_000.;
                (0.12 * (std::f64::consts::TAU * 40. * seconds).sin() +
                 0.013 * (std::f64::consts::TAU * 120. * seconds).sin()) as f32
            }).collect();
            capture.push(&mut pcm);
        }
        let wire: Vec<f64> = frames.try_iter().flatten().map(|pcm| f64::from(pcm) / 32768.).collect();
        assert!((48_000 - FRAME..=48_000).contains(&wire.len()));
        let span = &wire[12_000..36_000];
        let amplitude = |hz: f64| {
            let (sin, cos) = span.iter().enumerate().fold((0., 0.), |(a, b), (i, x)| {
                let (s, c) = (std::f64::consts::TAU * hz * i as f64 / f64::from(RATE)).sin_cos();
                (a + x * s, b + x * c)
            });
            2. * sin.hypot(cos) / span.len() as f64
        };
        let (rumble, voice) = (amplitude(40.), amplitude(120.));
        assert!(rumble < 0.04, "40 Hz wire amplitude {rumble:.4}");
        assert!((0.011..=0.014).contains(&voice), "quiet 120 Hz wire amplitude {voice:.4}");
    }

    #[test]
    fn resampler_keeps_duration_across_chunks() {
        let mut down = Resampler::new(48_000, RATE);
        let mut out = Vec::new();
        for _ in 0..100 {
            down.process(&[0.5; 480], &mut out);
        }
        assert!((out.len() as i64 - 24_000).abs() <= 2, "{}", out.len());
        assert!(out.iter().skip(1).all(|v| (v - 0.5).abs() < 1e-6));

        let mut up = Resampler::new(RATE, 44_100);
        let mut out = Vec::new();
        for _ in 0..50 {
            up.process(&[0.25; 480], &mut out);
        }
        assert!((out.len() as i64 - 44_100).abs() <= 2, "{}", out.len());
    }

    #[test]
    fn host_state_updates_the_snapshot_and_ends_with_its_reason() {
        let mut snapshot = Snapshot::connecting();
        let now = Instant::now();
        let state = json!({"type": "state", "phase": "speaking", "caption": {"speaker": "tot", "text": "The build passed."}, "notice": null});
        assert_eq!(apply(&mut snapshot, &state, now), None);
        assert_eq!(snapshot.phase, Phase::Speaking);
        assert_eq!(snapshot.caption, Some((true, "The build passed.".into())));
        assert_eq!(apply(&mut snapshot, &json!({"type": "state", "phase": "bogus", "caption": null, "notice": "I didn’t catch that."}), now), None);
        assert_eq!(snapshot.phase, Phase::Speaking);
        assert_eq!(snapshot.caption, None);
        assert_eq!(snapshot.notice.as_deref(), Some("I didn’t catch that."));
        let overlap = json!({"type": "state", "phase": "speaking", "captions": [
            {"speaker": "you", "text": "I’m still asking this."}, {"speaker": "tot", "text": "The build passed."}
        ]});
        assert_eq!(apply(&mut snapshot, &overlap, now), None);
        assert_eq!(snapshot.captions.as_deref(), Some(&[(false, "I’m still asking this.".into()), (true, "The build passed.".into())][..]));
        assert_eq!(apply(&mut snapshot, &json!({"type": "summarizing"}), now), None);
        assert!(snapshot.summarizing && snapshot.phase == Phase::Closing);
        assert_eq!(snapshot.captions.as_deref(), Some(&[][..]));
        assert_eq!(apply(&mut snapshot, &json!({"type": "ended", "reason": "Voice ended after 2 minutes of quiet."}), now),
            Some(Some("Voice ended after 2 minutes of quiet.".into())));
        assert_eq!(apply(&mut snapshot, &json!({"type": "ended", "reason": null}), now), Some(None));
    }

    #[test]
    fn only_connected_time_counts_and_muting_does_not_hide_playback() {
        let mut snapshot = Snapshot::connecting();
        let start = Instant::now();
        apply(&mut snapshot, &json!({"type": "state", "phase": "connecting"}), start);
        assert!(!snapshot.sample(start + Duration::from_secs(8), 45, 12));
        assert_eq!(snapshot.elapsed_seconds, None);

        let connected = start + Duration::from_secs(9);
        apply(&mut snapshot, &json!({"type": "state", "phase": "listening"}), connected);
        assert_eq!(snapshot.elapsed_seconds, Some(0));
        assert!(snapshot.sample(connected + Duration::from_millis(65), 45, 12));
        assert_eq!(snapshot.mic[METER_BARS - 1], 45);
        assert_eq!(snapshot.speaker[METER_BARS - 1], 12);

        snapshot.muted = true;
        apply(&mut snapshot, &json!({"type": "state", "phase": "speaking"}), connected + Duration::from_secs(2));
        assert!(snapshot.sample(connected + Duration::from_secs(3), 76, 57));
        assert_eq!(snapshot.elapsed_seconds, Some(3));
        assert_eq!(snapshot.mic[METER_BARS - 1], 0);
        assert_eq!(snapshot.speaker[METER_BARS - 1], 57);

        snapshot.phase = Phase::Closing;
        assert!(!snapshot.sample(connected + Duration::from_secs(8), 0, 0));
        assert_eq!(snapshot.elapsed_seconds, Some(3));
    }

    #[test]
    fn peak_level_ignores_noise_floor_and_responds_to_speech() {
        assert_eq!(peak_level(0.0), 0);
        assert_eq!(peak_level(0.005), 0);
        let soft = peak_level(0.02);
        let normal = peak_level(0.08);
        assert!(soft >= 15 && normal > soft, "soft={soft}, normal={normal}");
        assert_eq!(peak_level(0.8), 100);
    }

    #[test]
    fn voice_socket_requires_tls_off_this_machine() {
        let ticket = "a".repeat(43);
        let remote = reqwest::Url::parse("ws://tot.example/api/voice/socket").unwrap();
        assert!(connect(&remote, &ticket).unwrap_err().contains("invalid voice ticket"));
        let local = reqwest::Url::parse("ws://127.0.0.1:9/api/voice/socket").unwrap();
        assert!(connect(&local, "short").unwrap_err().contains("invalid voice ticket"));
    }
}

/// Drives a whole call against a local host: `TOT_VOICE_E2E_ENDPOINT=http://127.0.0.1:PORT/`.
#[cfg(test)]
#[test]
#[ignore]
fn live_call_against_local_host() {
    let endpoint = std::env::var("TOT_VOICE_E2E_ENDPOINT").expect("TOT_VOICE_E2E_ENDPOINT");
    let host = Host::new(crate::host::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    let call = VoiceCall::start(host, None, None);
    let started = Instant::now();
    let mut phases = Vec::new();
    let mut captions = Vec::new();
    while started.elapsed() < Duration::from_secs(15) {
        let snapshot = call.snapshot();
        if phases.last() != Some(&snapshot.phase) {
            phases.push(snapshot.phase);
        }
        if let Some(caption) = snapshot.caption.clone().filter(|c| captions.last() != Some(c)) {
            captions.push(caption);
        }
        if let Some(reason) = snapshot.ended {
            panic!("ended early: {reason:?} after {phases:?}");
        }
        if phases.contains(&Phase::Speaking) && snapshot.phase == Phase::Listening {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    call.end();
    while call.snapshot().ended.is_none() && started.elapsed() < Duration::from_secs(25) {
        std::thread::sleep(Duration::from_millis(10));
    }
    println!("phases: {phases:?}\ncaptions: {captions:?}");
    assert_eq!(call.snapshot().ended, Some(None), "a user-ended call has no failure reason");
    for phase in [Phase::Connecting, Phase::Listening, Phase::Hearing, Phase::Thinking, Phase::Speaking] {
        assert!(phases.contains(&phase), "{phase:?} missing from {phases:?}");
    }
    assert!(captions.contains(&(false, "What changed today?".into())));
    assert!(captions.iter().any(|(tot, text)| *tot && text.contains("release notes")));
}
