//! Live Voice with the main Tot chat. The host runs the call: this side only captures the
//! microphone, plays Tot's audio and shows the host's state. Audio is 24 kHz mono PCM16 both ways.
//!
//! Desktop microphones have no echo cancellation here, so the microphone is held while Tot's
//! audio plays. The Interrupt control stops Tot; with headphones the call behaves the same.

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
        atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
        mpsc::{Receiver, Sender, TryRecvError, channel},
    },
    time::{Duration, Instant},
};
use tungstenite::{Error, Message, client::IntoClientRequest, http::header::SEC_WEBSOCKET_PROTOCOL};

const PROTOCOL: &str = "tot-voice-v1";
const RATE: u32 = 24_000;
/// 40 ms of 24 kHz mono samples per frame sent to the host.
const FRAME: usize = 960;
/// Hold the microphone this long after Tot's audio stops, so its tail is not heard back.
const ECHO_TAIL_MS: u64 = 300;
const METER_INTERVAL: Duration = Duration::from_millis(55);
pub const METER_BARS: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Connecting,
    Listening,
    Hearing,
    Thinking,
    NeedsInput,
    Speaking,
    Closing,
}

impl Phase {
    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "connecting" => Self::Connecting,
            "listening" => Self::Listening,
            "hearing" => Self::Hearing,
            "thinking" => Self::Thinking,
            "needs-input" => Self::NeedsInput,
            "speaking" => Self::Speaking,
            "closing" => Self::Closing,
            _ => return None,
        })
    }

    pub fn label(self, muted: bool) -> &'static str {
        match self {
            Self::Connecting => "Connecting…",
            Self::Listening if muted => "Muted",
            Self::Listening => "Listening",
            Self::Hearing => "Hearing you",
            Self::Thinking => "Tot is working",
            Self::NeedsInput => "Tot needs your input in the chat",
            Self::Speaking => "Tot is speaking",
            Self::Closing => "Ending…",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub phase: Phase,
    /// Who is speaking (`true` for Tot) and the latest words.
    pub caption: Option<(bool, String)>,
    pub notice: Option<String>,
    pub muted: bool,
    connected_at: Option<Instant>,
    pub elapsed_seconds: Option<u64>,
    pub mic: [u8; METER_BARS],
    pub speaker: [u8; METER_BARS],
    /// Set once the call is over, with the reason when it ended on its own or failed.
    pub ended: Option<Option<String>>,
}

impl Snapshot {
    fn connecting() -> Self {
        Self {
            phase: Phase::Connecting,
            caption: None,
            notice: None,
            muted: false,
            connected_at: None,
            elapsed_seconds: None,
            mic: [0; METER_BARS],
            speaker: [0; METER_BARS],
            ended: None,
        }
    }

    fn sample(&mut self, now: Instant, mic: u8, speaker: u8) -> bool {
        let Some(connected_at) = self.connected_at else { return false };
        if self.phase == Phase::Closing {
            return false;
        }
        let seconds = Some(now.duration_since(connected_at).as_secs());
        let mic = if self.muted { 0 } else { mic };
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
}

fn peak_level(peak: f32) -> u8 {
    ((peak - 0.008).max(0.).sqrt() * 165.).min(100.) as u8
}

enum Command {
    Mute(bool),
    Interrupt,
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

    pub fn start(host: Host, wake: Option<rune::Waker>) -> Self {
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
                let reason = run(&host, &state, &inbox, &notify).err();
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

    pub fn interrupt(&self) {
        let _ = self.commands.send(Command::Interrupt);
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
    _input: cpal::Stream,
    _output: cpal::Stream,
    frames: Receiver<Vec<i16>>,
    playback: Arc<Mutex<VecDeque<f32>>>,
    output_rate: u32,
    to_output: Resampler,
    muted: Arc<AtomicBool>,
    levels: Arc<AudioLevels>,
    failed: Arc<Mutex<Option<String>>>,
}

fn microphone_error(error: cpal::Error) -> String {
    match error.kind() {
        cpal::ErrorKind::PermissionDenied => if cfg!(target_os = "macos") {
            "Allow microphone access for Tot in System Settings › Privacy & Security › Microphone, then start voice again."
        } else {
            "Tot isn’t allowed to use the microphone. Check your system’s audio permissions, then start voice again."
        }.into(),
        cpal::ErrorKind::DeviceBusy => "Another app is using the microphone. Close it, then start voice again.".into(),
        _ => "Tot couldn’t open the microphone. Check your audio input, then start voice again.".into(),
    }
}

impl Audio {
    fn open() -> Result<Self, String> {
        let system = cpal::default_host();
        let input = system.default_input_device().ok_or("No microphone is available.")?;
        let output = system.default_output_device().ok_or("No speaker or headphones are available.")?;
        let input_config = input.default_input_config().map_err(microphone_error)?;
        let output_config = output.default_output_config()
            .map_err(|_| "Tot couldn’t open your speaker or headphones.".to_string())?;

        let muted = Arc::new(AtomicBool::new(false));
        let failed = Arc::new(Mutex::new(None));
        let clock = Instant::now();
        let last_played = Arc::new(AtomicU64::new(0));
        let playback = Arc::new(Mutex::new(VecDeque::new()));
        let levels = Arc::new(AudioLevels::default());
        let (frames_tx, frames) = channel();

        let capture = Capture {
            channels: input_config.channels().max(1) as usize,
            resampler: Resampler::new(input_config.sample_rate(), RATE),
            pending: Vec::with_capacity(FRAME * 2),
            frames: frames_tx,
            muted: muted.clone(),
            levels: levels.clone(),
            last_played: last_played.clone(),
            clock,
        };
        let input_stream = match input_config.sample_format() {
            SampleFormat::F32 => build_input::<f32>(&input, input_config.config(), capture, failed.clone()),
            SampleFormat::I16 => build_input::<i16>(&input, input_config.config(), capture, failed.clone()),
            SampleFormat::U16 => build_input::<u16>(&input, input_config.config(), capture, failed.clone()),
            SampleFormat::I32 => build_input::<i32>(&input, input_config.config(), capture, failed.clone()),
            _ => return Err("This microphone’s audio format isn’t supported.".into()),
        }?;
        let play = Playback {
            channels: output_config.channels().max(1) as usize,
            queue: playback.clone(),
            levels: levels.clone(),
            last_played,
            clock,
        };
        let output_stream = match output_config.sample_format() {
            SampleFormat::F32 => build_output::<f32>(&output, output_config.config(), play, failed.clone()),
            SampleFormat::I16 => build_output::<i16>(&output, output_config.config(), play, failed.clone()),
            SampleFormat::U16 => build_output::<u16>(&output, output_config.config(), play, failed.clone()),
            SampleFormat::I32 => build_output::<i32>(&output, output_config.config(), play, failed.clone()),
            _ => return Err("This speaker’s audio format isn’t supported.".into()),
        }?;
        input_stream.play().map_err(microphone_error)?;
        output_stream.play().map_err(|_| "Tot couldn’t start audio playback.".to_string())?;
        Ok(Self {
            _input: input_stream,
            _output: output_stream,
            frames,
            playback,
            output_rate: output_config.sample_rate(),
            to_output: Resampler::new(RATE, output_config.sample_rate()),
            muted,
            levels,
            failed,
        })
    }

    fn play(&mut self, pcm: &[u8]) {
        let samples: Vec<f32> = pcm.chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let mut out = Vec::with_capacity(samples.len() * self.output_rate as usize / RATE as usize + 2);
        self.to_output.process(&samples, &mut out);
        if let Ok(mut queue) = self.playback.lock() {
            // Two minutes of queued speech is far beyond any reply; drop the excess.
            let room = (self.output_rate as usize * 120).saturating_sub(queue.len());
            queue.extend(out.into_iter().take(room));
        }
    }

    fn flush(&mut self) {
        if let Ok(mut queue) = self.playback.lock() {
            queue.clear();
        }
    }
}

struct Capture {
    channels: usize,
    resampler: Resampler,
    pending: Vec<i16>,
    frames: Sender<Vec<i16>>,
    muted: Arc<AtomicBool>,
    levels: Arc<AudioLevels>,
    last_played: Arc<AtomicU64>,
    clock: Instant,
}

impl Capture {
    fn push(&mut self, mono: &[f32]) {
        let since = (self.clock.elapsed().as_millis() as u64).saturating_sub(self.last_played.load(Ordering::Relaxed));
        if self.muted.load(Ordering::Relaxed) || since < ECHO_TAIL_MS {
            self.pending.clear();
            return;
        }
        let peak = mono.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        self.levels.mic.fetch_max(peak_level(peak), Ordering::Relaxed);
        let mut out = Vec::with_capacity(mono.len());
        self.resampler.process(mono, &mut out);
        self.pending.extend(out.into_iter().map(|v| (v.clamp(-1.0, 1.0) * 32767.0) as i16));
        while self.pending.len() >= FRAME {
            let rest = self.pending.split_off(FRAME);
            let frame = std::mem::replace(&mut self.pending, rest);
            let _ = self.frames.send(frame);
        }
    }
}

struct Playback {
    channels: usize,
    queue: Arc<Mutex<VecDeque<f32>>>,
    levels: Arc<AudioLevels>,
    last_played: Arc<AtomicU64>,
    clock: Instant,
}

fn build_input<T>(device: &cpal::Device, config: cpal::StreamConfig, mut capture: Capture,
    failed: Arc<Mutex<Option<String>>>) -> Result<cpal::Stream, String>
where T: SizedSample + Send + 'static, f32: FromSample<T> {
    let mut mono = Vec::new();
    device.build_input_stream::<T, _, _>(config, move |data: &[T], _| {
        mono.clear();
        mono.extend(data.chunks(capture.channels)
            .map(|frame| frame.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / frame.len() as f32));
        capture.push(&mono);
    }, move |error| {
        if !matches!(error.kind(), cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied)
            && let Ok(mut slot) = failed.lock() {
            slot.get_or_insert_with(|| "The microphone stopped working. Start voice again.".into());
        }
    }, None).map_err(microphone_error)
}

fn build_output<T>(device: &cpal::Device, config: cpal::StreamConfig, play: Playback,
    failed: Arc<Mutex<Option<String>>>) -> Result<cpal::Stream, String>
where T: SizedSample + FromSample<f32> + Send + 'static {
    device.build_output_stream::<T, _, _>(config, move |data: &mut [T], _| {
        let mut queue = play.queue.lock().ok();
        let mut played = false;
        let mut peak = 0.0_f32;
        for frame in data.chunks_mut(play.channels) {
            let value = queue.as_mut().and_then(|q| q.pop_front());
            played |= value.is_some();
            let value = value.unwrap_or(0.0);
            peak = peak.max(value.abs());
            let sample = T::from_sample_(value);
            frame.iter_mut().for_each(|slot| *slot = sample);
        }
        if played {
            play.last_played.store(play.clock.elapsed().as_millis() as u64, Ordering::Relaxed);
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
struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    fn new(from: u32, to: u32) -> Self {
        Self { step: from.max(1) as f64 / to.max(1) as f64, pos: 0.0, last: 0.0 }
    }

    fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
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
            snapshot.notice = event["notice"].as_str().map(str::to_owned);
            None
        }
        Some("ended") => Some(event["reason"].as_str().map(str::to_owned)),
        _ => None,
    }
}

fn run(host: &Host, state: &Mutex<Snapshot>, commands: &Receiver<Command>, notify: &dyn Fn())
    -> Result<(), String> {
    let mut audio = Audio::open()?;
    let (url, ticket) = host.voice_ticket()?;
    let mut socket = connect(&url, &ticket)?;
    let mut ending: Option<Instant> = None;
    let mut next_meter = Instant::now();
    loop {
        loop {
            match commands.try_recv() {
                Ok(Command::Mute(muted)) => audio.muted.store(muted, Ordering::Relaxed),
                Ok(Command::Interrupt) => {
                    audio.flush();
                    socket.send(Message::text(json!({"type": "interrupt"}).to_string())).map_err(|_| lost())?;
                }
                Ok(Command::End) | Err(TryRecvError::Disconnected) => {
                    if ending.is_none() {
                        ending = Some(Instant::now());
                        audio.muted.store(true, Ordering::Relaxed);
                        audio.flush();
                        socket.send(Message::text(json!({"type": "end"}).to_string())).map_err(|_| lost())?;
                    }
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        if ending.is_some_and(|at| at.elapsed() > Duration::from_secs(7)) {
            let _ = socket.close(None);
            return Ok(());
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
        if let Some(reason) = audio.failed.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = socket.send(Message::text(json!({"type": "end"}).to_string()));
            let _ = socket.close(None);
            return Err(reason);
        }
        for frame in audio.frames.try_iter().take(16) {
            let bytes: Vec<u8> = frame.iter().flat_map(|s| s.to_le_bytes()).collect();
            socket.send(Message::binary(bytes)).map_err(|_| lost())?;
        }
        match socket.read() {
            Ok(Message::Binary(pcm)) => audio.play(&pcm),
            Ok(Message::Text(text)) => {
                let Ok(event) = serde_json::from_str::<Value>(&text) else { continue };
                if event["type"] == "flush" {
                    audio.flush();
                    continue;
                }
                let ended = state.lock().ok().and_then(|mut snapshot| apply(&mut snapshot, &event, Instant::now()));
                notify();
                if let Some(reason) = ended {
                    let _ = socket.close(None);
                    return reason.map_or(Ok(()), Err);
                }
            }
            Ok(Message::Close(_)) | Err(Error::ConnectionClosed | Error::AlreadyClosed) => {
                return if ending.is_some() { Ok(()) } else { Err(lost()) };
            }
            Ok(_) => {}
            Err(Error::Io(e)) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
            Err(_) => return if ending.is_some() { Ok(()) } else { Err(lost()) },
        }
    }
}

fn lost() -> String {
    "Voice lost its connection to the Tot host. Your chat is unaffected.".into()
}

#[cfg(test)]
mod tests {
    use super::*;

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
    let call = VoiceCall::start(host, None);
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
