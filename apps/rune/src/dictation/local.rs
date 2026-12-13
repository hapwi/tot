use super::RATE;
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

const CLI: &str = "whisper-cli";
const MODEL: &str = "ggml-base.en.bin";
const MODEL_BYTES: u64 = 147_964_211;
const VERSION: &[u8] = b"whisper.cpp version: 1.9.6";
const OUTPUT_LIMIT: u64 = 1024 * 1024;
const CLEANUP: &str = "trim-hesitations";

pub(crate) fn directory() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("Tot couldn’t find this device’s dictation folder.")?;
    let data = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home.join(".local/share"))
    };
    Ok(data.join("tot-rune").join("dictation"))
}

pub(crate) fn cleanup_enabled(dir: &Path) -> bool {
    fs::read(dir.join(CLEANUP)).is_ok_and(|flag| flag == b"on")
}

pub(crate) fn set_cleanup(dir: &Path, enabled: bool) -> Result<(), String> {
    let path = dir.join(CLEANUP);
    let result = if enabled {
        fs::create_dir_all(dir).and_then(|()| fs::write(path, b"on"))
    } else {
        match fs::remove_file(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    };
    result.map_err(|_| "Tot couldn’t save the dictation setting on this device.".into())
}

pub(super) struct Recognizer {
    executable: PathBuf,
    model: PathBuf,
    cleanup: bool,
}

pub(crate) fn asset_status(dir: &Path) -> Result<(), &'static str> {
    let exe = dir.join(CLI);
    match fs::metadata(&exe) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err("The whisper-cli runtime is missing.");
        }
        Ok(meta) if meta.is_file() && meta.permissions().mode() & 0o111 != 0 => {}
        _ => return Err("Tot can’t execute whisper-cli. Check its file permissions."),
    }
    let model = dir.join(MODEL);
    match fs::metadata(&model) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err("The English speech model ggml-base.en.bin is missing.");
        }
        Ok(meta) if meta.is_file() && meta.len() == MODEL_BYTES => {}
        _ => return Err("The English speech model is incomplete or invalid."),
    }
    let mut magic = [0; 4];
    if File::open(model)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_err()
        || magic != *b"lmgg"
    {
        return Err("Tot can’t read the English speech model or its format is invalid.");
    }
    Ok(())
}

impl Recognizer {
    pub(super) fn prepare(
        dir: &Path,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Option<Self>, String> {
        asset_status(dir)
            .map_err(|error| format!("{error} See Settings › General › Dictation."))?;
        let engine = Self {
            executable: dir.join(CLI),
            model: dir.join(MODEL),
            cleanup: cleanup_enabled(dir),
        };
        let version = run(
            engine.command().arg("--version"),
            &[],
            Duration::from_secs(5),
            cancelled,
        )
        .map_err(|_| "Tot couldn’t run whisper-cli. Check the local dictation setup in Settings › General.")?;
        match version {
            None => Ok(None),
            Some(version) if version.trim_ascii() == VERSION => Ok(Some(engine)),
            Some(_) => Err(
                "Local dictation needs whisper-cli 1.9.6. See Settings › General › Dictation."
                    .into(),
            ),
        }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.executable);
        command.env_clear();
        command
    }

    pub(super) fn transcribe(
        &self,
        pcm: &[i16],
        cancelled: &impl Fn() -> bool,
    ) -> Result<Option<String>, String> {
        #[derive(Deserialize)]
        struct Output {
            transcription: Vec<Segment>,
        }
        #[derive(Deserialize)]
        struct Segment {
            text: String,
        }

        let mut command = self.command();
        command.arg("--model").arg(&self.model).args([
            "--language",
            "en",
            "--file",
            "-",
            "--no-prints",
            "--output-json",
            "--output-file",
            "-",
        ]);
        let deadline = Duration::from_secs(30 + 2 * pcm.len() as u64 / u64::from(RATE));
        let Some(bytes) = run(&mut command, &wav(pcm), deadline, cancelled)? else {
            return Ok(None);
        };
        let output: Output = serde_json::from_slice(&bytes)
            .map_err(|_| "The local speech runtime returned an unreadable transcript.")?;
        let text = output
            .transcription
            .iter()
            .map(|segment| segment.text.trim())
            .filter(|segment| !segment.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        Ok(Some(if self.cleanup {
            remove_leading_hesitations(&text).into()
        } else {
            text
        }))
    }
}

pub(super) fn remove_leading_hesitations(mut text: &str) -> &str {
    while let Some((word, rest)) = text.split_once(", ")
        && matches!(word, "Um" | "um" | "Uh" | "uh")
        && rest.starts_with(|ch: char| ch.is_ascii_lowercase())
    {
        text = rest;
    }
    text
}

fn wav(pcm: &[i16]) -> Vec<u8> {
    let length = (pcm.len() * 2) as u32;
    let mut wav = Vec::with_capacity(44 + length as usize);
    wav.extend(b"RIFF");
    wav.extend((36 + length).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 2).to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(length.to_le_bytes());
    wav.extend(pcm.iter().flat_map(|sample| sample.to_le_bytes()));
    wav
}

fn run(
    command: &mut Command,
    input: &[u8],
    timeout: Duration,
    cancelled: &impl Fn() -> bool,
) -> Result<Option<Vec<u8>>, String> {
    if cancelled() {
        return Ok(None);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Tot couldn’t start the local speech runtime. Check its installation.")?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    thread::scope(|scope| {
        let send = scope.spawn(move || stdin.write_all(input));
        let receive = scope.spawn(move || {
            let mut bytes = Vec::new();
            stdout.take(OUTPUT_LIMIT + 1).read_to_end(&mut bytes)?;
            Ok::<_, io::Error>(bytes)
        });
        let result = wait(&mut child, timeout, cancelled);
        if !matches!(&result, Ok(Some(_))) {
            let _ = child.kill();
            let _ = child.wait();
        }
        let written = send.join().ok().and_then(Result::ok);
        let bytes = receive.join().ok().and_then(Result::ok);
        let Some(status) = result? else {
            return Ok(None);
        };
        if !status.success() || written.is_none() {
            return Err("The local speech runtime couldn’t read the model or recording. Check local dictation setup.".into());
        }
        let bytes = bytes
            .filter(|bytes| bytes.len() as u64 <= OUTPUT_LIMIT)
            .ok_or("The local speech runtime returned an unreadable transcript.")?;
        Ok(Some(bytes))
    })
}

fn wait(
    child: &mut Child,
    timeout: Duration,
    cancelled: &impl Fn() -> bool,
) -> Result<Option<ExitStatus>, String> {
    let start = Instant::now();
    loop {
        if cancelled() {
            return Ok(None);
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|_| "Tot lost contact with the local speech runtime.")?
        {
            return Ok(Some(status));
        }
        if start.elapsed() >= timeout {
            return Err("On-device transcription took too long. Try a shorter recording.".into());
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests;
