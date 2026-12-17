// Parakeet Unified English, Q8_0 by Handy Computer (CC BY 4.0). See docs/dictation.md.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::mpsc::{self, Receiver, TryRecvError},
    time::Duration,
};

pub(super) const NAME: &str = "parakeet-unified-en-0.6b-Q8_0.gguf";
const URL: &str = "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/7e948f21b7bdbac698d3318db9d350f1096f3b6c/parakeet-unified-en-0.6b-Q8_0.gguf";
const SIZE: u64 = 731_357_568;
const HASH: &str = "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795";
const SAVE_ERROR: &str = "Couldn’t save the model. Check disk space and folder permissions.";
const CONNECTION: &str = "Model download interrupted. Check your connection and retry.";
const INVALID: &str = "The speech model didn’t pass verification. Download it again.";

// Downloads replace the file atomically. A failed load only applies to that copy.
static FAILED_LOAD: std::sync::Mutex<Option<(u64, u64)>> = std::sync::Mutex::new(None);

pub(super) fn record_load(key: (u64, u64), loaded: bool) {
    let mut failed = FAILED_LOAD.lock().unwrap_or_else(|e| e.into_inner());
    if !loaded {
        *failed = Some(key);
    } else if *failed == Some(key) {
        *failed = None;
    }
}

pub(crate) fn needs_repair(dir: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let failed = *FAILED_LOAD.lock().unwrap_or_else(|e| e.into_inner());
    failed.is_some_and(|key| fs::metadata(dir.join(NAME)).is_ok_and(|m| (m.dev(), m.ino()) == key))
}

#[cfg(test)]
pub(crate) fn fixture_model(dir: &Path, loaded: bool) {
    use std::os::unix::fs::MetadataExt;
    let file = File::create(dir.join(NAME)).unwrap();
    file.set_len(SIZE).unwrap();
    let m = file.metadata().unwrap();
    record_load((m.dev(), m.ino()), loaded);
}

pub(crate) fn installed(dir: &Path) -> bool {
    fs::metadata(dir.join(NAME)).is_ok_and(|m| m.is_file() && m.len() == SIZE)
}

fn verified_copy(
    mut source: impl Read,
    mut out: impl Write,
    size: u64,
    hash: &str,
    progress: impl Fn(u8) -> bool,
) -> Result<(), String> {
    let mut buffer = vec![0u8; 128 * 1024];
    let mut digest = Sha256::new();
    let mut count = 0u64;
    loop {
        let n = source.read(&mut buffer).map_err(|_| CONNECTION)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > size {
            return Err(INVALID.into());
        }
        out.write_all(&buffer[..n]).map_err(|_| SAVE_ERROR)?;
        digest.update(&buffer[..n]);
        if !progress((100 * count / size) as u8) {
            return Err("Download cancelled.".into());
        }
    }
    if count != size
        || digest
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
            != hash
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn install(dir: &Path, progress: impl Fn(u8) -> bool) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| SAVE_ERROR)?;
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|_| CONNECTION)?;
    let response = client
        .get(URL)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| CONNECTION)?;
    let tmp = dir.join(format!(".{NAME}.{}.part", uuid::Uuid::new_v4()));
    let file = File::create_new(&tmp).map_err(|_| SAVE_ERROR)?;
    let result = verified_copy(response, &file, SIZE, HASH, &progress).and_then(|()| {
        file.sync_all().map_err(|_| SAVE_ERROR)?;
        if !progress(100) {
            return Err("Download cancelled.".into());
        }
        fs::rename(&tmp, dir.join(NAME)).map_err(|_| SAVE_ERROR.into())
    });
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

enum Update {
    Progress(u8),
    Done(Result<(), String>),
}

#[derive(Default)]
pub(crate) struct Download {
    reader: Option<Receiver<Update>>,
    pub(crate) percent: u8,
    pub(crate) error: Option<String>,
}

impl Download {
    pub(crate) fn active(&self) -> bool {
        self.reader.is_some()
    }
    pub(crate) fn cancel(&mut self) {
        *self = Self::default();
    }
    pub(crate) fn start(&mut self, wake: Option<rune::Waker>) {
        if self.active() {
            return;
        }
        self.cancel();
        let (send, reader) = mpsc::channel();
        let worker = std::thread::Builder::new()
            .name("tot-speech-setup".into())
            .spawn(move || {
                let notify = |event| {
                    let ok = send.send(event).is_ok();
                    if ok && let Some(wake) = &wake {
                        wake();
                    }
                    ok
                };
                let last = std::cell::Cell::new(0);
                let result = super::local::directory().and_then(|dir| {
                    install(&dir, |percent| {
                        (last.replace(percent) == percent && percent < 100)
                            || notify(Update::Progress(percent))
                    })
                });
                notify(Update::Done(result));
            });
        if worker.is_ok() {
            self.reader = Some(reader);
        } else {
            self.error = Some("Couldn’t start the download. Try again.".into());
        }
    }

    pub(crate) fn poll(&mut self) -> bool {
        let Some(rx) = &self.reader else {
            return false;
        };
        let mut changed = false;
        loop {
            match rx.try_recv() {
                Ok(Update::Progress(n)) => {
                    self.percent = n;
                    changed = true;
                }
                Ok(Update::Done(result)) => {
                    self.error = result.err();
                    break;
                }
                Err(TryRecvError::Empty) => return changed,
                Err(TryRecvError::Disconnected) => {
                    self.error = Some(CONNECTION.into());
                    break;
                }
            }
        }
        self.reader = None;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_complete_verified_downloads_are_accepted() {
        let data = b"GGUF";
        let hash = Sha256::digest(data)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let copy =
            |bytes: &[u8], cancel: bool| verified_copy(bytes, Vec::new(), 4, &hash, |_| !cancel);
        assert!(copy(data, false).is_ok());
        for invalid in [b"GGU".as_slice(), b"GGUFX", b"junk"] {
            assert!(copy(invalid, false).is_err());
        }
        assert!(copy(data, true).is_err());
    }

    #[test]
    #[ignore = "Downloads the pinned model and uses a local 16kHz mono float32 speech fixture"]
    fn real_parakeet_stream() {
        let dir = std::path::PathBuf::from(std::env::var_os("TOT_TEST_MODEL_DIR").unwrap());
        if !installed(&dir) {
            install(&dir, |_| true).unwrap();
        }
        use super::super::engine::{CHUNK, Weights, options};
        let mut weights = Weights::default();
        let pcm: Vec<_> = fs::read(dir.join("test.f32"))
            .unwrap()
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        for phase in ["cold", "warm"] {
            let start = std::time::Instant::now();
            let mut session = weights.session(&dir).unwrap();
            let mut stream = session.stream(&Default::default(), &options()).unwrap();
            let ready = start.elapsed();
            assert!(stream.text().full.is_empty());
            for chunk in pcm.chunks(CHUNK) {
                stream.feed(chunk).unwrap();
            }
            stream.finalize().unwrap();
            let text = stream.text().full.to_lowercase();
            assert!(text.contains("front") && text.contains("center"), "{text}");
            eprintln!(
                "{phase} stream ready in {ready:?}, total {:?}",
                start.elapsed()
            );
        }
    }
}
