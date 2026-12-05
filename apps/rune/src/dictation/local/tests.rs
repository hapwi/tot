use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("tot-dictation-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn runtime(&self, script: &str) {
        let path = self.0.join(CLI);
        fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn model(&self) {
        let mut file = File::create(self.0.join(MODEL)).unwrap();
        file.write_all(b"lmgg").unwrap();
        file.set_len(MODEL_BYTES).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn missing_assets_or_wrong_runtime_are_rejected_before_capture() {
    let fixture = Fixture::new();
    let prepare = || Recognizer::prepare(&fixture.0, &|| false).err().unwrap();
    assert!(prepare().starts_with("The whisper-cli runtime is missing."));
    fixture.runtime("#!/bin/sh\nprintf 'whisper.cpp version: 1.9.5\\n'\n");
    assert!(prepare().starts_with("The English speech model ggml-base.en.bin is missing."));
    fs::write(fixture.0.join(MODEL), b"partial").unwrap();
    assert!(prepare().starts_with("The English speech model is incomplete or invalid."));
    fixture.model();
    assert!(prepare().starts_with("Local dictation needs whisper-cli 1.9.6."));
}

#[test]
fn synthetic_audio_is_piped_to_whisper_and_only_its_transcript_is_returned() {
    let fixture = Fixture::new();
    fixture.runtime(
        r#"#!/bin/sh
if [ "$1" = '--version' ]; then
    printf 'whisper.cpp version: 1.9.6\n'
    exit
fi
[ "$1" = '--model' ] && [ -f "$2" ] && shift 2 || exit 2
[ "$*" = '--language en --file - --no-prints --output-json --output-file -' ] || exit 3
[ "$(/usr/bin/od -An -tx1 -v | /usr/bin/tr -d ' \n')" = '524946462c00000057415645666d74201000000001000100803e0000007d00000200100064617461080000000100feff03000400' ] || exit 4
printf '%s\n' '{"transcription":[{"text":" Um, keep this."},{"text":" Mention \"um\" and résumé."}]}'
"#,
    );
    fixture.model();
    let transcribe = || {
        Recognizer::prepare(&fixture.0, &|| false)
            .unwrap()
            .unwrap()
            .transcribe(&[1, -2, 3, 4], &|| false)
            .unwrap()
            .unwrap()
    };
    assert_eq!(transcribe(), "Um, keep this. Mention \"um\" and résumé.");
    set_cleanup(&fixture.0, true).unwrap();
    assert_eq!(transcribe(), "keep this. Mention \"um\" and résumé.");
    set_cleanup(&fixture.0, false).unwrap();
    assert_eq!(transcribe(), "Um, keep this. Mention \"um\" and résumé.");
}

#[test]
fn optional_cleanup_leaves_quoted_names_and_meaningful_words_alone() {
    for literal in [
        "\"Um, please wait\" is the caption.",
        "Um, Inc. owns the mark.",
        "Um, I meant the company name.",
        "Name it um, please.",
        "Uh-oh, do not delete anything.",
        "I like this, you know.",
        "The UM team wrote um.",
    ] {
        assert_eq!(remove_leading_hesitations(literal), literal);
    }
    assert_eq!(
        remove_leading_hesitations("Um, uh, don't send that."),
        "don't send that."
    );
}

#[test]
fn cancelling_local_transcription_stops_the_child_while_it_is_running() {
    let fixture = Fixture::new();
    let started = fixture.0.join("started");
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", ": > \"$1\"; exec /bin/sleep 30", "fixture"])
        .arg(&started);
    let result = run(&mut command, &[], Duration::from_secs(3), &|| {
        started.exists()
    });
    assert_eq!(result, Ok(None));
    assert!(started.exists());
}
