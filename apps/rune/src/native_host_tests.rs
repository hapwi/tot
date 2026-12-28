use super::*;
use std::os::unix::fs::symlink;
fn setup(
    owner: &Supervisor,
    bundle: &Path,
    directory: &Path,
    home: &Path,
    path: &OsStr,
    port: u16,
) -> Result<(), String> {
    install(owner, bundle, directory, home, path, port, Change::Setup).map_err(String::from)
}

#[test]
#[ignore = "requires a staged Blood release and the offline Codex peer"]
fn native_host_fresh_setup() {
    let bundle = PathBuf::from(std::env::var_os("TOT_TEST_BLOOD_BUNDLE").unwrap());
    let peer = PathBuf::from(std::env::var_os("TOT_TEST_CODEX_PEER").unwrap());
    let home = Path::new("/tmp").join(format!("tot-setup-{}", uuid::Uuid::new_v4().simple()));
    fs::DirBuilder::new().mode(0o700).create(&home).unwrap();
    let base = home.join("tot-host");
    let directory = base.join("supervisor");
    let owner = Supervisor::listen(directory.clone()).unwrap();
    let bin = home.join("bin");
    fs::create_dir(&bin).unwrap();
    symlink("/usr/bin/python3", bin.join("python3")).unwrap();
    symlink("/bin/false", bin.join("codex")).unwrap();
    let install = || setup(&owner, &bundle, &directory, &home, bin.as_os_str(), 0);
    let legacy = home.join("tot");
    fs::create_dir(&legacy).unwrap();
    fs::write(legacy.join("tot.sqlite"), b"preserve").unwrap();
    assert_eq!(install().unwrap_err().to_string(), PRESERVE);
    assert_eq!(fs::read(legacy.join("tot.sqlite")).unwrap(), b"preserve");
    fs::rename(&legacy, home.join("held")).unwrap();
    let corrupt = home.join("host");
    stage_bundle(&bundle, &corrupt, None, false).unwrap();
    let manifest = corrupt.join(MANIFEST);
    let original = fs::read(&manifest).unwrap();
    let mut forged: Value = serde_json::from_slice(&original).unwrap();
    forged["hostProgram"] = json!("node");
    fs::write(&manifest, forged.to_string()).unwrap();
    let error = setup(&owner, &corrupt, &directory, &home, bin.as_os_str(), 0).unwrap_err();
    assert!(error.contains("Blood host"));
    assert!(!base.join("native").exists());
    fs::write(manifest, original).unwrap();
    fs::write(corrupt.join(BINARY), b"invalid").unwrap();
    let error = setup(&owner, &corrupt, &directory, &home, bin.as_os_str(), 0).unwrap_err();
    assert!(error.to_string().contains("does not match"));
    assert!(!base.join("native").exists());
    assert!(install().unwrap_err().to_string().contains("Codex catalog"));
    assert!(!base.join("native").exists());
    assert!(!directory.join("tot-local.service.json").exists());
    assert!(!base.join("installation.json").exists());
    fs::remove_file(bin.join("codex")).unwrap();
    symlink(peer, bin.join("codex")).unwrap();
    install().unwrap();
    let receipt_path = base.join("installation.json");
    let receipt: Value = serde_json::from_slice(&fs::read(&receipt_path).unwrap()).unwrap();
    let unit = service_for_start(&directory, "tot-local.service").unwrap();
    assert_eq!(
        receipt_path.metadata().unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(receipt["unitSha256"], sha(unit.as_bytes()));
    assert_eq!(receipt["runtime"], "blood");
    assert_eq!(install().unwrap_err().to_string(), PRESERVE);
    let instance = receipt["instanceId"].as_str().unwrap();
    owner.prepare_native_quit(instance).unwrap();
    owner.close(&["tot-local.service"]);

    // The conversation must still open if the configured provider was
    // uninstalled between sessions.
    fs::remove_file(bin.join("codex")).unwrap();
    let owner = Supervisor::listen(directory.clone()).unwrap();
    owner.start("tot-local.service").unwrap();
    verify(&receipt, receipt["origin"].as_str().unwrap()).unwrap();
    owner.prepare_native_quit(instance).unwrap();
    owner.close(&["tot-local.service"]);
    let spec: Value = serde_json::from_str(&unit).unwrap();
    let data = base.join("native/state");
    let host = data.join("tot.db");
    let run = || {
        Command::new(base.join("native/host/bin/tot-host"))
            .current_dir(base.join("native/host"))
            .env_clear()
            .envs(
                spec["environment"]
                    .as_object()
                    .unwrap()
                    .iter()
                    .map(|(k, v)| (k, v.as_str().unwrap())),
            )
            .env("TOT_NATIVE_ENVIRONMENT", "different")
            .env("TOT_APP_SERVICE_LEASE", "1")
            .stdin(Stdio::piped())
            .output()
            .unwrap()
    };
    let mismatch = run();
    assert!(!mismatch.status.success() && mismatch.stdout.is_empty());
    fs::rename(&host, data.join("held")).unwrap();
    assert!(!run().status.success());
    assert!(!host.exists());
    fs::remove_dir_all(home).unwrap();
}

struct TempHome(PathBuf);
impl TempHome {
    fn new() -> Self {
        let path = Path::new("/tmp").join(format!("tot-switch-{}", uuid::Uuid::new_v4().simple()));
        private_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
}
impl Drop for TempHome {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sql(path: &Path, sql: &str) -> String {
    let mut query = Command::new("sqlite3")
        .args(["-bail", "-batch", "-cmd", ".timeout 3000"])
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    query
        .stdin
        .take()
        .unwrap()
        .write_all(sql.as_bytes())
        .unwrap();
    let output = query.wait_with_output().unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .trim_end()
        .to_owned()
}

fn release() -> PathBuf {
    PathBuf::from(std::env::var_os("TOT_TEST_BLOOD_BUNDLE").unwrap())
}

#[test]
#[ignore = "requires a staged Blood release and sqlite3"]
fn native_host_migrates_a_stopped_installation() {
    migration_fixture(false);
}

#[test]
#[ignore = "requires a staged Blood release and sqlite3"]
fn native_host_migrates_from_update_button() {
    migration_fixture(true);
}

fn migration_fixture(supervised: bool) {
    let temp = TempHome::new();
    let dir = &temp.0;
    let source = dir.join("source");
    let home = source.join("home");
    let base = source.join("tot-host");
    let old = source.join("tot");
    let directory = base.join("supervisor");
    let program = base.join("releases/original");
    let data = old.join("chat/backend-data/userdata");
    for path in [
        home.clone(),
        data.join("attachments"),
        old.join("chat/workspace"),
        old.join("act-as/coach"),
        old.join("photos"),
        source.join("repo"),
        dir.join("threads"),
        program.clone(),
    ] {
        fs::create_dir_all(path).unwrap();
    }
    let owner = Supervisor::listen(directory.clone()).unwrap();
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../backend/blood-fixtures/upgrade");
    let input = |file: &str| {
        fs::read_to_string(fixture.join(file))
            .unwrap()
            .replace("@ROOT@", dir.to_str().unwrap())
    };
    let expected: Value = serde_json::from_str(&input("expected.json")).unwrap();
    let made = &expected["source"];
    let env = made["environmentId"].as_str().unwrap();
    fs::write(data.join("environment-id"), env).unwrap();
    fs::write(data.join("server-owner.sqlite"), "").unwrap();
    for (name, contents) in expected["files"].as_object().unwrap() {
        assert!(
            Path::new(name)
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
        );
        fs::write(dir.join(name), contents.as_str().unwrap()).unwrap();
    }
    fs::copy(
        fixture.join("marker.png"),
        old.join("photos")
            .join(format!("{}.png", made["photo"].as_str().unwrap())),
    )
    .unwrap();
    let db = old.join("tot.sqlite");
    let execution = data.join("statev2.sqlite");
    sql(&db, &input("store.sql"));
    sql(&execution, &input("execution.sql"));
    let original = (fs::read(&db).unwrap(), fs::read(&execution).unwrap());
    let instance = sql(
        &db,
        "SELECT value->>'$' FROM settings WHERE key='pairing:instanceId'",
    );
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    // Only the previous service *record* is present. No old executable is needed.
    let unit = json!({"args":[program.join("bin/node"),format!("--env-file-if-exists={}",base.join("host.env").display()),program.join(if supervised { "src/server.js" } else { "src/server.ts" })],
        "cwd":program,"restart":"on-failure","restartSec":2,"environment":{
            "HOME":home,"PATH":"/usr/bin:/bin","TOT_PORT":port.to_string(),"TOT_DATA_DIR":old,"TOT_HOST_RELEASE":"1",
            "TOT_SUPERVISOR":directory,"NODE_OPTIONS":"never-carry-forward","TOT_APNS_TOPIC":"test.example"
        }}).to_string();
    let receipt = json!({"product":"Tot","version":"2.30.1","sourceCommit":"a".repeat(40),"root":program,"dataDir":old,
        "unitSha256":sha(unit.as_bytes()),"port":port,"origin":format!("http://127.0.0.1:{port}"),"instanceId":instance,
        "chatEnvironmentId":env,"workerEnvironmentId":env}).to_string();
    let record = base.join("installation.json");
    fs::write(&record, &receipt).unwrap();
    fs::write(program.join(MANIFEST), &receipt).unwrap();
    fs::write(directory.join(UNIT), &unit).unwrap();
    fs::write(directory.join("tot-chat.service.json"), "previous").unwrap();
    let migrate = || {
        install(
            &owner,
            &release(),
            &directory,
            &home,
            home.as_os_str(),
            0,
            Change::Migrate {
                instance: instance.clone(),
                receipt: sha(receipt.as_bytes()),
            },
        )
    };
    assert!(owner.start("tot-local.service").is_err());
    assert!(migrate().is_err()); // port still in use
    drop(listener);
    fs::write(directory.join(UNIT), "changed").unwrap();
    assert!(migrate().is_err());
    // Older launchd/systemd installations can use their original service
    // after it has been stopped and parked outside the service manager.
    let parked = base.join("offline/host-service");
    fs::create_dir(parked.parent().unwrap()).unwrap();
    fs::rename(directory.join(UNIT), &parked).unwrap();
    for marker in [
        "# Tot released host service v1\n",
        "<plist version=\"1.0\">",
    ] {
        let text = format!("{marker} {0}/bin/node {0}/src/server.ts", program.display());
        let mut saved: Value = serde_json::from_str(&receipt).unwrap();
        saved["unitSha256"] = json!(sha(text.as_bytes()));
        let bytes = serde_json::to_vec(&saved).unwrap();
        fs::write(&record, &bytes).unwrap();
        let request = Change::Migrate {
            instance: instance.clone(),
            receipt: sha(&bytes),
        };
        assert!(Installed::load(&directory, &request, &home).is_err());
        fs::write(&parked, text).unwrap();
        let found = Installed::load(&directory, &request, &home)
            .unwrap()
            .unwrap();
        fs::write(base.join("host.env"), "changed").unwrap();
        assert!(found.unchanged(&base).is_err());
        fs::remove_file(base.join("host.env")).unwrap();
    }
    fs::write(&record, &receipt).unwrap();
    let config = "# previous configuration\nexport TOT_PUBLIC_ORIGIN=\"https://example.ts.net\" # existing\nTOT_T3_PUBLIC_ENDPOINT='https://example.ts.net:8443'\nTOT_APNS_TOPIC=file.value\nNODE_OPTIONS=ignored\nTOT_BLOOD_CODEX=/tmp/ignored\nGH_TOKEN=do-not-copy\n";
    fs::write(base.join("host.env"), config).unwrap();
    fs::write(directory.join(UNIT), &unit).unwrap();
    assert_eq!(fs::read_to_string(&record).unwrap(), receipt);
    assert!(!base.join("native").exists());
    // Unknown files are never repurposed. An interrupted import with
    // the exact same receipt can be retried while preserving its files.
    let staged = base.join("native");
    private_dir(&staged).unwrap();
    fs::write(staged.join("import.pending"), "foreign").unwrap();
    assert!(migrate().is_err());
    fs::write(staged.join("import.pending"), sha(receipt.as_bytes())).unwrap();
    // Recovery is available offline even without a provider executable.
    if supervised {
        use std::io::{BufRead, BufReader};
        use std::os::unix::net::UnixListener;
        owner.close(&["tot-local.service"]);
        let socket = UnixListener::bind(directory.join("supervisor.sock")).unwrap();
        let peer = std::thread::spawn(move || {
            for expected in [
                ("host-owner", "tot-local.service"),
                ("status", "tot-chat.service"),
                ("host-owner", "tot-local.service"),
                ("status", "tot-chat.service"),
                ("stop", "tot-chat.service"),
                ("start", "tot-chat.service"),
                ("start", "tot-local.service"),
                ("host-owner", "tot-local.service"),
                ("status", "tot-chat.service"),
                ("stop", "tot-chat.service"),
                ("host-owner", "tot-local.service"),
            ] {
                let (mut stream, _) = socket.accept().unwrap();
                let mut line = String::new();
                BufReader::new(&stream).read_line(&mut line).unwrap();
                let req: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(req["action"], expected.0);
                assert_eq!(req["unit"], expected.1);
                writeln!(stream, "{}", json!({"ok":true,"status":"active"})).unwrap();
            }
        });
        private_dir(&program.join("bin")).unwrap();
        private_dir(&program.join("scripts")).unwrap();
        write_new(
            &program.join("scripts/host-install.js"),
            b"--prepare-quit",
            0o600,
        )
        .unwrap();
        write_new(
            &program.join("bin/node"),
            br#"#!/bin/sh
[ "$2" = --prepare-quit ] || exit 2
if [ -f busy ]; then
  echo '"Tot is still working or waiting for a decision. Try again when idle."'
  exit 1
fi
"#,
            0o700,
        )
        .unwrap();
        let update = |bundle: &Path| {
            bridge(
                bundle,
                &directory,
                &home,
                home.as_os_str(),
                Change::Migrate {
                    instance: instance.clone(),
                    receipt: sha(receipt.as_bytes()),
                },
                false,
            )
        };
        fs::write(program.join("busy"), "").unwrap();
        assert!(matches!(
            update(&release()),
            Err(HostUpdateInstallError::WaitingForWork { .. })
        ));
        fs::remove_file(program.join("busy")).unwrap();
        assert!(update(&program).is_err());
        assert_eq!(fs::read_to_string(&record).unwrap(), receipt);
        update(&release()).unwrap();
        peer.join().unwrap();
    } else {
        migrate().unwrap();
        assert!(migrate().is_err());
        owner.close(&["tot-local.service"]);
    }
    assert!(base.read_dir().unwrap().any(|e| {
        e.unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("unconfirmed-")
    }));
    assert!(!staged.join("import.pending").exists());
    let selected: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(selected["instanceId"], instance);
    assert_eq!(selected["runtime"], "blood");
    assert_eq!(selected["chatEnvironmentId"], env);
    assert_eq!(selected["port"], port);
    let service = service_for_start(&directory, "tot-local.service").unwrap();
    assert!(!service.contains("NODE_OPTIONS"));
    assert!(service.contains("test.example"));
    let parsed: Value = serde_json::from_str(&service).unwrap();
    assert_eq!(
        parsed["environment"]["TOT_PUBLIC_ORIGIN"],
        "https://example.ts.net"
    );
    assert_eq!(
        parsed["environment"]["TOT_T3_PUBLIC_ENDPOINT"],
        "https://example.ts.net:8443"
    );
    assert!(
        !service.contains("file.value")
            && !service.contains("ignored")
            && !service.contains("do-not-copy")
    );
    assert_eq!(fs::read_to_string(base.join("host.env")).unwrap(), config);
    assert!(!directory.join(UNIT).exists());
    assert!(!directory.join("tot-chat.service.json").exists());
    assert_eq!(
        fs::read_to_string(base.join("native/previous/installation.json")).unwrap(),
        receipt
    );
    assert_eq!(
        fs::read_to_string(base.join("native/previous").join(UNIT)).unwrap(),
        unit
    );
    let copied = base.join("native/state/tot.db");
    assert_eq!(
        sql(
            &copied,
            "SELECT count(*) FROM messages WHERE work_id IN ('upgrade-message-0','upgrade-message-1')"
        ),
        "4"
    );
    assert_eq!(
        original,
        (fs::read(&db).unwrap(), fs::read(&execution).unwrap())
    );
    let reopened = Supervisor::listen(directory).unwrap();
    reopened.start("tot-local.service").unwrap();
    verify(&selected, selected["origin"].as_str().unwrap()).unwrap();
    reopened.close(&["tot-local.service"]);
}

#[test]
#[ignore = "requires a staged Blood release, sqlite3 and an offline Codex peer"]
fn native_host_updates_only_when_idle_and_recovers_on_failure() {
    let temp = TempHome::new();
    let home = &temp.0;
    let base = home.join("tot-host");
    let directory = base.join("supervisor");
    let owner = Supervisor::listen(directory.clone()).unwrap();
    let bin = home.join("bin");
    fs::create_dir(&bin).unwrap();
    symlink(
        std::env::var_os("TOT_TEST_CODEX_PEER").unwrap(),
        bin.join("codex"),
    )
    .unwrap();
    setup(&owner, &release(), &directory, home, bin.as_os_str(), 0).unwrap();
    let record = base.join("installation.json");
    let initial = fs::read(&record).unwrap();
    let mut current: Value = serde_json::from_slice(&initial).unwrap();
    let instance = current["instanceId"].as_str().unwrap().to_string();
    let origin = current["origin"].as_str().unwrap().to_string();
    let data = base.join("native/state");
    let database = data.join("tot.db");
    let candidate = home.join("host");
    let mut meta = stage_bundle(&release(), &candidate, None, false).unwrap();
    meta["version"] = json!("99.0.0");
    meta["sourceCommit"] = json!("b".repeat(40));
    fs::write(candidate.join(MANIFEST), meta.to_string()).unwrap();
    let update = |digest: &str| {
        install(
            &owner,
            &candidate,
            &directory,
            home,
            bin.as_os_str(),
            0,
            Change::Update {
                instance: instance.clone(),
                receipt: digest.into(),
                stable_return: false,
            },
        )
    };
    // Simulate the separate receipt/unit format of an earlier Blood build.
    let service = current
        .as_object_mut()
        .unwrap()
        .remove("nativeService")
        .unwrap();
    fs::write(directory.join(UNIT), service.as_str().unwrap()).unwrap();
    fs::write(&record, current.to_string()).unwrap();
    let original = fs::read(&record).unwrap();
    let digest = sha(&original);
    assert!(update(&sha(&initial)).is_err());
    sql(
        &database,
        r#"INSERT INTO settings(key,value) VALUES('update-test','"preserved"')"#,
    );
    sql(
        &database,
        r#"INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        VALUES('held','test',1,'codex','codex','queued','now','{"queueHeld":true}')"#,
    );
    assert!(matches!(
        update(&digest),
        Err(HostUpdateInstallError::WaitingForWork { .. })
    ));
    verify(&current, &origin).unwrap();
    assert_eq!(fs::read(&record).unwrap(), original);
    sql(
        &database,
        "UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='held'",
    );
    // Fail preparation after the old process has released its lease.
    let request = Change::Update {
        instance: instance.clone(),
        receipt: digest.clone(),
        stable_return: false,
    };
    let blocked = Candidate::stage(&candidate, &directory, home, 0, &request, false).unwrap();
    let collision = blocked.slot.join(UPDATE_SNAPSHOT).join("tot.db");
    fs::write(collision, b"occupied").unwrap();
    let error = replace(&owner, &directory, home, bin.as_os_str(), blocked);
    assert!(error.is_err());
    assert_eq!(fs::read(&record).unwrap(), original);
    verify(&current, &origin).unwrap();
    // Simulate a stale receipt at the final check, after the candidate starts.
    let mut stale = Candidate::stage(&candidate, &directory, home, 0, &request, false).unwrap();
    let recovery = stale.slot.join(UPDATE_SNAPSHOT).join("tot.db");
    {
        let _guard = owner.begin_change(Some(&instance)).unwrap();
        stale.old.as_mut().unwrap().bytes.push(b'\n');
        assert!(
            stale
                .activate(&owner, &directory, home, bin.as_os_str())
                .is_err()
        );
    }
    drop(stale);
    assert_eq!(fs::read(&record).unwrap(), original);
    assert!(recovery.is_file());
    assert_eq!(sql(&recovery, "PRAGMA integrity_check"), "ok");
    owner.start("tot-local.service").unwrap();
    verify(&current, &origin).unwrap();
    update(&digest).unwrap();
    assert!(update(&digest).is_err());
    let after: Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    for key in [
        "instanceId",
        "chatEnvironmentId",
        "workerEnvironmentId",
        "dataDir",
        "origin",
        "port",
    ] {
        assert_eq!(current[key], after[key]);
    }
    assert_eq!(after["version"], "99.0.0");
    assert_eq!(after["sourceCommit"], meta["sourceCommit"]);
    verify(&after, &origin).unwrap();
    let selected = Path::new(after["root"].as_str().unwrap()).parent().unwrap();
    let previous = selected.join("previous");
    assert_eq!(
        fs::read(previous.join("installation.json")).unwrap(),
        original
    );
    assert!(!selected.join(UPDATE_SNAPSHOT).exists());
    assert!(!previous.join("tot.db").exists());
    assert!(recovery.is_file());
    assert_eq!(
        sql(
            &database,
            "SELECT value FROM settings WHERE key='update-test'"
        ),
        r#""preserved""#
    );
    assert_eq!(
        sql(
            &database,
            "SELECT status FROM orchestration_v2_projection_runs WHERE run_id='held'"
        ),
        "completed"
    );
    assert_eq!(sql(&database, "PRAGMA integrity_check"), "ok");
    owner.prepare_native_quit(&instance).unwrap();
    owner.close(&["tot-local.service"]);
    let reopened = Supervisor::listen(directory).unwrap();
    reopened.start("tot-local.service").unwrap();
    verify(&after, &origin).unwrap();
    reopened.prepare_native_quit(&instance).unwrap();
    reopened.close(&["tot-local.service"]);
}

#[test]
fn split_upgrade_uses_the_published_receipt_for_recovery() {
    let tmp = TempHome::new();
    let data = tmp.0.join("state");
    let previous = tmp.0.join("previous");
    private_dir(&data).unwrap();
    private_dir(&previous).unwrap();
    let mut old = Installed {
        bytes: vec![],
        config: None,
        receipt: json!({"runtime": "blood"}),
        unit: String::new(),
        spec: Value::Null,
        data: data.clone(),
        native: true,
    };
    for name in [
        "tot-dev.sqlite",
        "tot-dev.execution.sqlite",
        "tot-dev.sqlite-wal",
    ] {
        fs::write(data.join(name), name).unwrap();
    }
    fs::write(data.join("tot.db"), "unconfirmed").unwrap();
    fs::write(data.join("tot.db-wal"), "unconfirmed WAL").unwrap();
    // Without a transition marker another database must be left alone.
    assert!(preserve_unconfirmed(&old).is_err());
    private_dir(&data.join("tot.db.partial")).unwrap();
    preserve_unconfirmed(&old).unwrap();
    let failed = fs::read_dir(&tmp.0)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("unconfirmed-")
        })
        .unwrap();
    assert_eq!(fs::read(failed.join("tot.db")).unwrap(), b"unconfirmed");
    assert_eq!(
        fs::read(failed.join("tot.db-wal")).unwrap(),
        b"unconfirmed WAL"
    );
    assert!(!data.join("tot.db").exists());
    assert!(!data.join("tot.db-wal").exists());
    assert_eq!(
        fs::read(data.join("tot-dev.sqlite")).unwrap(),
        b"tot-dev.sqlite"
    );
    // A later attempt was selected, but the process died before archival.
    fs::write(data.join("tot.db"), "selected").unwrap();
    old.receipt["database"] = json!("tot.db");
    preserve_unconfirmed(&old).unwrap();
    archive_originals(&data, &previous).unwrap();
    for name in [
        "tot-dev.sqlite",
        "tot-dev.execution.sqlite",
        "tot-dev.sqlite-wal",
    ] {
        assert_eq!(
            fs::read(previous.join("originals").join(name)).unwrap(),
            name.as_bytes()
        );
        assert!(!data.join(name).exists());
    }
    assert_eq!(fs::read(data.join("tot.db")).unwrap(), b"selected");
}
