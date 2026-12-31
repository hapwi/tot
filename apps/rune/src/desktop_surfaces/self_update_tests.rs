//! Isolated unit, security, headless Rune UI, and realistic end-to-end package update tests
//! for native Rune desktop self-updates (Linux & macOS fixtures, scratch state only).

use super::client::DesktopClient;
use super::models::{DesktopSurface, SettingsTab};
use super::self_update::*;
use super::*;
use crate::appearance::AppearanceStore;
use rune::{Env, Runtime};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};
use std::thread;
use std::time::{Duration, Instant};

struct ScratchDir(PathBuf);
impl ScratchDir {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("tot-rune-upd-{prefix}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct HarnessState {
    surfaces: DesktopSurfacesState,
}

#[test]
fn cross_project_host_update_review_opens_the_exact_decision_thread() {
    let scratch = ScratchDir::new("update-decision");
    let (server, _) = spawn_fleet_http_server(|_| (404, "Not Found", vec![], b"{}".to_vec()));
    let mut state = crate::tests::state(&server, false);
    let client = state.surfaces.client.clone();
    state.surfaces = DesktopSurfacesState::with_stores(
        client, AppearanceStore::new(Some(scratch.path().join("appearance.json"))),
        fleet_test_env(scratch.path().join("work"), "0.80.0"),
    );
    state.catalog = serde_json::from_value(json!({
        "environmentId":"owned",
        "projectBots":[
            {"id":"other-bot", "name":"Other", "projectId":"other", "threadId":"other-lead"},
            {"id":"bbp-bot", "name":"BBP", "projectId":"bbp", "threadId":"bbp-lead"}
        ]
    })).unwrap();
    state.page = crate::Page::Project("other-bot".into());
    state.surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(serde_json::from_value(json!({
            "request":{"id":"update-attempt", "phase":"installing"},
            "blockingDecision":{
                "environmentId":"owned", "projectId":"bbp", "botId":"bbp-bot", "projectTitle":"BBP",
                "threadId":"bbp-worker", "threadTitle":"Check the roster", "requestId":"bbp-live-question",
                "kind":"question"
            }
        })).unwrap()),
        release_check: None,
    });
    let mut rt = Runtime::new(state, |s: &crate::State, cx| {
        let colors = s.surfaces.colors(cx.system_dark());
        super::settings_system::host_update_decision(&s.surfaces, |s: &mut crate::State| &mut s.surfaces, &colors)
            .expect("authorized host update has a review route")
    }, (500., 300.), Env::new(false, 1.));
    rt.frame(1. / 60.);
    let button = rt.elements().into_iter().find(|el|
        el.key.as_deref() == Some("host-update-review-decision")).unwrap();
    let [x, y, w, h] = button.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(1. / 60.);
    rt.update(|s, _| {
        let decision = s.surfaces.review_update_decision.take().expect("button requested review");
        s.review_host_update_decision(decision);
        assert!(matches!(&s.page, crate::Page::Worker { project, thread }
            if project == "bbp-bot" && thread == "bbp-worker"));
        assert_eq!(s.update_decision_focus.as_ref().unwrap().request_id, "bbp-live-question");
    });
}

fn click_key(rt: &mut Runtime<HarnessState>, key: &str) {
    let elem = rt
        .elements()
        .into_iter()
        .find(|el| el.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing element {key}"));
    let [x, y, w, h] = elem.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(1. / 60.);
}

fn has_key(rt: &Runtime<HarnessState>, key: &str) -> bool {
    rt.elements()
        .into_iter()
        .any(|el| el.key.as_deref() == Some(key))
}

fn pump_until(rt: &mut Runtime<HarnessState>, mut pred: impl FnMut(&HarnessState) -> bool) {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        rt.update(|s, _| {
            s.surfaces.poll(start.elapsed().as_secs_f64());
        });
        rt.frame(1. / 60.);
        if pred(&rt.state) {
            return;
        }
        thread::sleep(Duration::from_millis(15));
    }
    panic!("timed out waiting for Rune state condition");
}

#[derive(Clone)]
pub(super) struct RecordedReq {
    pub(super) path: String,
    headers: HashMap<String, String>,
}

pub(super) fn spawn_http_server<F>(handler: F) -> (String, Arc<Mutex<Vec<RecordedReq>>>)
where
    F: Fn(&RecordedReq) -> (u16, &'static str, Vec<(String, String)>, Vec<u8>) + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let recorded_clone = recorded.clone();
    let handler = Arc::new(handler);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
                continue;
            }
            let path = request_line
                .split_whitespace()
                .nth(1)
                .unwrap_or("/")
                .to_owned();
            let mut headers = HashMap::new();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                    break;
                }
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim().to_owned();
                    if key == "content-length" {
                        content_len = val.parse().unwrap_or(0);
                    }
                    headers.insert(key, val);
                }
            }
            if content_len > 0 {
                let mut discard = vec![0u8; content_len];
                let _ = reader.read_exact(&mut discard);
            }
            let req = RecordedReq { path, headers };
            recorded_clone.lock().unwrap().push(req.clone());
            let (status, reason, extra_headers, body) = handler(&req);
            let mut out = stream;
            let mut resp = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
                body.len()
            );
            for (k, v) in extra_headers {
                resp.push_str(&format!("{k}: {v}\r\n"));
            }
            resp.push_str("\r\n");
            let _ = out.write_all(resp.as_bytes());
            let _ = out.write_all(&body);
            let _ = out.flush();
        }
    });
    (format!("http://127.0.0.1:{}", addr.port()), recorded)
}

/// Compiles a tiny real native Linux ELF binary using `cc` that prints `tot-rune <version>`
/// on `--version`, and when invoked with `TOT_TEST_MARKER=<file>` writes `<version>` there.
fn compile_test_elf(out_path: &Path, version: &str) {
    let src_path = out_path.with_extension("c");
    let code = format!(
        r#"#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(int argc, char **argv) {{
    if (argc > 1 && (strcmp(argv[1], "--version") == 0 || strcmp(argv[1], "-V") == 0)) {{
        printf("tot-rune %s\n", "{version}");
        return 0;
    }}
    const char *marker = getenv("TOT_TEST_MARKER");
    if (marker && marker[0]) {{
        FILE *f = fopen(marker, "w");
        if (f) {{
            fprintf(f, "%s\n", "{version}");
            fclose(f);
        }}
    }}
    return 0;
}}
"#
    );
    fs::write(&src_path, code).unwrap();
    let status = Command::new("cc")
        .arg(&src_path)
        .arg("-o")
        .arg(out_path)
        .status()
        .expect("cc must be available to compile test ELF fixture");
    assert!(status.success(), "cc failed to compile test ELF fixture");
    let _ = fs::remove_file(&src_path);
}

fn create_zip(cwd: &Path, archive: &Path, entry: &str) {
    let status = Command::new("zip")
        .args(["-q", "-r", "-y"])
        .arg(archive)
        .arg(entry)
        .current_dir(cwd)
        .status()
        .expect("zip must be available");
    assert!(status.success(), "zip failed");
}

fn valid_commit() -> String {
    "a".repeat(40)
}

fn sample_manifest_json(
    version: &str,
    platform: &str,
    arch: &str,
    archive: &str,
    archive_sha: &str,
    exe_sha: &str,
    signing: &str,
) -> String {
    json!({
        "schemaVersion": 1,
        "shell": "rune-native",
        "hostProgram": "blood-v1",
        "serviceMode": "supervised-native",
        "product": "Tot",
        "version": version,
        "platform": platform,
        "arch": arch,
        "channel": "release",
        "sourceRepository": "hapwi/tot",
        "sourceTag": format!("v{version}"),
        "sourceCommit": valid_commit(),
        "bundleId": if platform == "darwin" { json!("com.hapwi.tot") } else { json!(null) },
        "executable": "tot",
        "executableSha256": exe_sha,
        "archive": archive,
        "sha256": archive_sha,
        "signing": signing,
    })
    .to_string()
}

fn wait_for_file(path: &Path, timeout: Duration) {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if path.is_file() {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
    panic!("timed out waiting for {}", path.display());
}

// ---------------------------------------------------------------------------
// 1. Version comparison & release notes sanitization
// ---------------------------------------------------------------------------

#[test]
fn version_comparison_and_notes_sanitization() {
    assert!(is_newer_version("0.81.0", "0.80.0"));
    assert!(!is_newer_version("0.80.0", "0.80.0"));
    assert!(!is_newer_version("0.79.9", "0.80.0"));
    assert!(is_newer_version("0.1.0", "0.9.9-alpha.5")); // stable transition
    assert!(!is_newer_version("0.9.9-alpha.5", "0.1.0")); // never downgrade to alpha
    assert!(is_newer_version("0.1.0-alpha.10", "0.1.0-alpha.2"));
    assert!(!is_release_version("01.0.0"));
    assert!(!is_release_version("0.1.0-alpha.0"));

    let raw = "## 0.81.0\n\
        - Native **Rune** updater with [link](https://evil.example) and <script>alert(1)</script>clean text\n\
        - Strips\u{202E}bidi\u{0007}controls\n\
        ## 0.80.0\n\
        - Older release bullet must not appear\n";
    let bold = sanitize_release_notes(Some("- **Café   [chats](https://example.com).** Read replies."), None).unwrap();
    assert_eq!(&bold.items[0][..bold.bold_prefixes[0]], "Café chats.");
    let notes = sanitize_release_notes(Some(raw), Some("0.81.0")).unwrap();
    assert_eq!(notes.more, 0);
    assert_eq!(
        notes.items,
        vec![
            "Native Rune updater with link and clean text",
            "Strips bidi controls",
        ]
    );
}

// ---------------------------------------------------------------------------
// 2. Manifest, checksum, archive entry & extracted tree security validation
// ---------------------------------------------------------------------------

// The publication verifier uses the same manifest, extraction and platform
// checks as the updater. No installed app, provider or user state is involved.
#[test]
#[ignore = "requires the published assets and an Apple Silicon Mac"]
fn verify_published_mac_archive() {
    assert!(cfg!(all(target_os = "macos", target_arch = "aarch64")));
    let version = std::env::var("TOT_TEST_UPDATE_VERSION").unwrap();
    assert!(is_release_version(&version));
    let assets = PathBuf::from(std::env::var_os("TOT_TEST_UPDATE_ASSETS").unwrap());
    let scratch = ScratchDir::new("published");
    let stage = scratch.path().join("stage");
    let platform = TargetPlatform::DarwinArm64;
    let names = asset_names(&version, platform).unwrap();
    let metadata = |name: &str| {
        let path = assets.join(name);
        assert!(fs::metadata(&path).unwrap().len() <= MAX_METADATA_BYTES);
        fs::read_to_string(path).unwrap()
    };
    let expected = parse_checksums(&metadata(&names.checksums), &names).unwrap();
    let text = metadata(&names.manifest);
    assert_eq!(sha256_file(&assets.join(&names.manifest)).unwrap(), expected.manifest);
    let manifest: ReleaseManifest = serde_json::from_str(&text).unwrap();
    verify_manifest(&manifest, &version, platform, &names, &expected.archive, true).unwrap();
    let archive = assets.join(&names.archive);
    let bytes = fs::metadata(&archive).unwrap().len();
    assert!(bytes <= MAX_ARCHIVE_BYTES && manifest.archive_size.is_none_or(|n| n == bytes));
    assert_eq!(sha256_file(&archive).unwrap(), expected.archive);
    unpack_update(&archive, &stage, platform, &DownloadProgressTracker::default()).unwrap();
    let executable = manifest.executable_sha256.as_deref().unwrap();
    let (app, _) = verify_mac_bundle(&stage, &version, executable, None).unwrap();
    let host = app.join("Contents/Resources/app/host");
    assert!(host.join("bin/tot-host").is_file() && host.join("tot-host-release.json").is_file());
    assert!(!host.join("bin/node").exists() && !host.join("runtime").exists());
}

#[test]
fn manifest_checksum_archive_and_tree_validation() {
    let names = asset_names("0.81.0", TargetPlatform::DarwinArm64).unwrap();
    assert_eq!(names.archive, "Tot-0.81.0-darwin-arm64.zip");
    assert_eq!(names.manifest, "Tot-0.81.0-darwin-arm64.manifest.json");
    assert_eq!(names.checksums, "Tot-0.81.0-darwin-arm64.sha256");

    let arch_sha = "1".repeat(64);
    let man_sha = "2".repeat(64);
    let exe_sha = "3".repeat(64);
    let checksums = format!("{arch_sha}  {}\n{man_sha}  {}\n", names.archive, names.manifest);
    let parsed = parse_checksums(&checksums, &names).unwrap();
    assert_eq!(parsed.archive, arch_sha);
    assert_eq!(parsed.manifest, man_sha);

    // Extra or malformed checksum lines rejected.
    assert!(parse_checksums(&format!("{checksums}{arch_sha}  extra.bin\n"), &names).is_err());
    assert!(parse_checksums("not-a-checksum\n", &names).is_err());

    // Valid Developer ID Mac manifest passes.
    let valid_mac: ReleaseManifest = serde_json::from_str(&sample_manifest_json(
        "0.81.0",
        "darwin",
        "arm64",
        &names.archive,
        &arch_sha,
        &exe_sha,
        "Developer ID Application: Tot Inc (TEAM123)",
    ))
    .unwrap();
    verify_manifest(&valid_mac, "0.81.0", TargetPlatform::DarwinArm64, &names, &arch_sha, true)
        .unwrap();

    for (program, mode) in [(None, None), (Some("node"), Some("supervised-native")), (Some("blood-v1"), Some("legacy"))] {
        let mut retired = valid_mac.clone();
        retired.host_program = program.map(String::from);
        retired.service_mode = mode.map(String::from);
        assert!(verify_manifest(&retired, "0.81.0", TargetPlatform::DarwinArm64, &names, &arch_sha, true)
            .unwrap_err().contains("Blood host"));
    }

    // Developer ID downgrade to ad-hoc is rejected!
    let adhoc_mac: ReleaseManifest = serde_json::from_str(&sample_manifest_json(
        "0.81.0",
        "darwin",
        "arm64",
        &names.archive,
        &arch_sha,
        &exe_sha,
        "Ad-hoc signature",
    ))
    .unwrap();
    assert!(
        verify_manifest(&adhoc_mac, "0.81.0", TargetPlatform::DarwinArm64, &names, &arch_sha, true)
            .is_err()
    );
    // Ad-hoc -> ad-hoc is allowed when current app is not Developer ID signed.
    verify_manifest(&adhoc_mac, "0.81.0", TargetPlatform::DarwinArm64, &names, &arch_sha, false)
        .unwrap();

    // Rejects legacy Electron manifest (electron field or wrong shell).
    let mut electron_val: serde_json::Value =
        serde_json::from_str(&sample_manifest_json(
            "0.81.0",
            "darwin",
            "arm64",
            &names.archive,
            &arch_sha,
            &exe_sha,
            "Developer ID Application: Tot Inc",
        ))
        .unwrap();
    electron_val["electron"] = json!("35.0.0");
    let electron_manifest: ReleaseManifest = serde_json::from_value(electron_val).unwrap();
    assert!(
        verify_manifest(
            &electron_manifest,
            "0.81.0",
            TargetPlatform::DarwinArm64,
            &names,
            &arch_sha,
            false
        )
        .is_err()
    );

    // Archive entry validation rejects traversal, absolute, and out-of-bundle paths.
    assert!(
        verify_archive_entries(&["Tot.app/Contents/MacOS/tot".into()], TargetPlatform::DarwinArm64)
            .is_ok()
    );
    assert!(verify_archive_entries(&["../escape".into()], TargetPlatform::LinuxX64).is_err());
    assert!(verify_archive_entries(&["/etc/passwd".into()], TargetPlatform::LinuxX64).is_err());
    assert!(
        verify_archive_entries(&["Other/file".into()], TargetPlatform::DarwinArm64).is_err()
    );

    // Extracted tree validation rejects escaping symlinks and allows safe internal symlinks.
    #[cfg(unix)]
    {
        let scratch = ScratchDir::new("tree");
        let root = scratch.path().join("stage");
        fs::create_dir_all(root.join("app/sub")).unwrap();
        fs::write(root.join("app/file.txt"), b"ok").unwrap();
        std::os::unix::fs::symlink("../file.txt", root.join("app/sub/good-link")).unwrap();
        verify_extracted_tree(&root).unwrap();

        std::os::unix::fs::symlink("../../../etc/passwd", root.join("app/sub/bad-link")).unwrap();
        assert!(verify_extracted_tree(&root).is_err());
    }
}

// ---------------------------------------------------------------------------
// 3. Direct download URL validation & zero credential leakage on redirects
// ---------------------------------------------------------------------------

#[test]
fn direct_download_enforces_auth_instance_and_no_redirect_credential_leak() {
    assert!(
        validate_release_download_url(
            "https://release-assets.githubusercontent.com/github-production-release-asset/123",
            None
        )
        .is_ok()
    );
    assert!(
        validate_release_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset/456",
            None
        )
        .is_ok()
    );
    assert!(validate_release_download_url("http://objects.githubusercontent.com/x", None).is_err());
    assert!(validate_release_download_url("https://evil.example/Tot.zip", None).is_err());
    assert!(
        validate_release_download_url("https://user:pass@objects.githubusercontent.com/x", None)
            .is_err()
    );
    assert!(
        validate_release_download_url("https://objects.githubusercontent.com:8443/x", None)
            .is_err()
    );

    // Host redirect on /direct/ must be rejected without following (no credential leak!).
    let (host_origin, host_reqs) = spawn_http_server(|req| {
        if req.path.contains("/direct/") {
            (
                302,
                "Found",
                vec![("Location".into(), "https://evil.example/steal".into())],
                Vec::new(),
            )
        } else {
            (404, "Not Found", vec![], Vec::new())
        }
    });
    let client = DesktopClient::new(&host_origin, "inst-1", "", None, None).unwrap();
    let err = client
        .resolve_desktop_update_ticket("0.81.0", "Tot-0.81.0-linux-x64.manifest.json")
        .unwrap_err();
    assert!(err.contains("redirect"), "unexpected error: {err}");
    assert_eq!(host_reqs.lock().unwrap().len(), 1);

    // Wrong x-tot-instance header on host ticket must be rejected.
    let (bad_inst_origin, _) = spawn_http_server(|_| {
        (
            200,
            "OK",
            vec![
                ("Content-Type".into(), "application/json".into()),
                ("x-tot-instance".into(), "wrong-instance".into()),
            ],
            br#"{"name":"Tot-0.81.0-linux-x64.manifest.json","url":"https://objects.githubusercontent.com/a","size":10}"#.to_vec(),
        )
    });
    let client_inst = DesktopClient::new(&bad_inst_origin, "inst-expected", "", None, None).unwrap();
    let err = client_inst
        .resolve_desktop_update_ticket("0.81.0", "Tot-0.81.0-linux-x64.manifest.json")
        .unwrap_err();
    assert!(err.contains("host identity changed"), "unexpected error: {err}");
}

// ---------------------------------------------------------------------------
// 4. Realistic E2E Linux package update (old -> new, Rune UI, launch & verify version)
// ---------------------------------------------------------------------------

fn write_linux_host_fixture(root: &Path, version: &str) {
    let host = root.join("resources/app/host");
    fs::create_dir_all(host.join("bin")).unwrap();
    let binary = host.join("bin/tot-host");
    fs::write(&binary, b"stub-blood").unwrap();
    fs::write(
        host.join("tot-host-release.json"),
        json!({
            "product": "Tot",
            "hostProgram": "blood-v1",
            "version": version,
            "sourceCommit": valid_commit(),
            "binarySha256": sha256_file(&binary).unwrap(),
        }).to_string(),
    ).unwrap();
}

#[test]
fn packaged_blood_host_must_match_the_desktop_release() {
    let scratch = ScratchDir::new("host-identity");
    let root = scratch.path();
    let host = root.join("resources/app/host");
    let mut manifest: ReleaseManifest = serde_json::from_str(&sample_manifest_json(
        "0.81.0", "linux", "x64", "fixture.zip", &"a".repeat(64), &"b".repeat(64), "fixture",
    )).unwrap();
    write_linux_host_fixture(root, "0.81.0");
    verify_packaged_identity(root, &host, &manifest, None).unwrap();
    manifest.source_commit = Some("0".repeat(40));
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
    manifest.source_commit = Some(valid_commit());
    write_linux_host_fixture(root, "0.80.0");
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
    write_linux_host_fixture(root, "0.81.0");
    let path = host.join("tot-host-release.json");
    let mut release = blood_host_release(&host).unwrap();
    release["hostProgram"] = json!("node");
    fs::write(&path, release.to_string()).unwrap();
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
    write_linux_host_fixture(root, "0.81.0");
    fs::write(host.join("bin/node"), include_bytes!("../../../../scripts/host-update-bridge.sh")).unwrap();
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
    fs::create_dir_all(host.join("scripts")).unwrap();
    fs::write(host.join("scripts/host-install.js"), b"").unwrap();
    verify_packaged_identity(root, &host, &manifest, None).unwrap();
    fs::write(host.join("scripts/host-install.js"), b"old installer").unwrap();
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
    fs::write(host.join("scripts/host-install.js"), b"").unwrap();
    fs::write(host.join("bin/node"), b"obsolete").unwrap();
    assert!(verify_packaged_identity(root, &host, &manifest, None).is_err());
}

#[test]
fn linux_e2e_package_update_old_to_new_verifies_version_and_preserves_state() {
    if TargetPlatform::current() != TargetPlatform::LinuxX64 {
        return;
    }
    let scratch = ScratchDir::new("linux-e2e");

    // 1. Set up isolated old v0.80.0 installation + simulated user config & host store.
    let install_root = scratch.path().join("install");
    let app_dir = install_root.join("Tot-linux-x64");
    fs::create_dir_all(app_dir.join("resources/app/host/bin")).unwrap();
    fs::create_dir_all(app_dir.join("resources/app/host/scripts")).unwrap();
    let old_exe = app_dir.join("tot");
    compile_test_elf(&old_exe, "0.80.0");
    fs::write(
        app_dir.join("resources/tot-release.json"),
        json!({ "product": "Tot", "version": "0.80.0", "platform": "linux", "arch": "x64" }).to_string(),
    )
    .unwrap();

    // Simulated saved connection, identity, and host store (must stay 100% untouched).
    let config_file = scratch.path().join("config/tot-rune/connection.json");
    fs::create_dir_all(config_file.parent().unwrap()).unwrap();
    let saved_conn = r#"{"version":1,"mode":"paired","endpoint":"https://tot.ts.net","instanceId":"inst-42","deviceId":"dev-1","accessToken":"secret-token","scopes":["read"]}"#;
    fs::write(&config_file, saved_conn).unwrap();

    let host_store_file = scratch.path().join("host-store/identity.json");
    fs::create_dir_all(host_store_file.parent().unwrap()).unwrap();
    let saved_identity = r#"{"instanceId":"inst-42","owner":"Test User"}"#;
    fs::write(&host_store_file, saved_identity).unwrap();

    // 2. Build realistic v0.81.0 Linux release package (zip + manifest.json + sha256).
    let build_dir = scratch.path().join("pkg-build");
    let new_pkg_dir = build_dir.join("Tot-linux-x64");
    write_linux_host_fixture(&new_pkg_dir, "0.81.0");
    let new_exe = new_pkg_dir.join("tot");
    compile_test_elf(&new_exe, "0.81.0");
    let new_exe_sha = sha256_file(&new_exe).unwrap();
    fs::write(
        new_pkg_dir.join("tot-release.json"),
        json!({ "product": "Tot", "version": "0.81.0", "platform": "linux", "arch": "x64" }).to_string(),
    )
    .unwrap();

    let artifacts_dir = scratch.path().join("artifacts");
    fs::create_dir_all(&artifacts_dir).unwrap();
    let names = asset_names("0.81.0", TargetPlatform::LinuxX64).unwrap();
    let zip_path = artifacts_dir.join(&names.archive);
    create_zip(&build_dir, &zip_path, "Tot-linux-x64");
    let zip_bytes = fs::read(&zip_path).unwrap();
    let zip_sha = sha256_file(&zip_path).unwrap();

    let manifest_text = sample_manifest_json(
        "0.81.0",
        "linux",
        "x64",
        &names.archive,
        &zip_sha,
        &new_exe_sha,
        "No application signing performed",
    );
    let manifest_path = artifacts_dir.join(&names.manifest);
    fs::write(&manifest_path, &manifest_text).unwrap();
    let manifest_sha = sha256_file(&manifest_path).unwrap();
    let checksums_text = format!(
        "{zip_sha}  {}\n{manifest_sha}  {}\n",
        names.archive, names.manifest
    );
    let checksums_bytes = checksums_text.as_bytes().to_vec();
    let manifest_bytes = manifest_text.as_bytes().to_vec();

    // 3. Spin up disposable CDN server (simulates 401 once on archive to test ticket renewal,
    //    and asserts ZERO auth/cookie/instance headers ever reach CDN).
    let archive_hits = Arc::new(AtomicUsize::new(0));
    let archive_hits_srv = archive_hits.clone();
    let zip_bytes_srv = zip_bytes.clone();
    let manifest_bytes_srv = manifest_bytes.clone();
    let checksums_bytes_srv = checksums_bytes.clone();
    let names_cdn = names.clone();
    let (cdn_origin, cdn_reqs) = spawn_http_server(move |req| {
        if req.path == format!("/cdn/{}", names_cdn.archive) {
            if archive_hits_srv.fetch_add(1, Ordering::SeqCst) == 0 {
                return (401, "Unauthorized", vec![], Vec::new());
            }
            return (
                200,
                "OK",
                vec![("Content-Type".into(), "application/octet-stream".into())],
                zip_bytes_srv.clone(),
            );
        }
        if req.path == format!("/cdn/{}", names_cdn.manifest) {
            return (
                200,
                "OK",
                vec![("Content-Type".into(), "application/json".into())],
                manifest_bytes_srv.clone(),
            );
        }
        if req.path == format!("/cdn/{}", names_cdn.checksums) {
            return (
                200,
                "OK",
                vec![("Content-Type".into(), "text/plain".into())],
                checksums_bytes_srv.clone(),
            );
        }
        (404, "Not Found", vec![], Vec::new())
    });

    // 4. Spin up disposable Tot host server.
    let cdn_origin_host = cdn_origin.clone();
    let names_host = names.clone();
    let zip_len = zip_bytes.len();
    let manifest_len = manifest_bytes.len();
    let checksums_len = checksums_bytes.len();
    let zip_sha_host = zip_sha.clone();
    let manifest_sha_host = manifest_sha.clone();
    let newer_published = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let newer_on_host = newer_published.clone();
    let (host_origin, host_reqs) = spawn_http_server(move |req| {
        let inst = ("x-tot-instance".into(), "inst-42".into());
        let json_ct = ("Content-Type".into(), "application/json".into());
        if req.path.starts_with("/api/desktop-updates?") {
            let version = if newer_on_host.load(Ordering::SeqCst) { "0.81.0" } else { "0.80.1" };
            let body = json!({
                "available": true,
                "version": version,
                "releaseUrl": format!("https://github.com/hapwi/tot/releases/tag/v{version}"),
                "notes": format!("## {version}\n- Faster native Rune startup\n- Verified self-update flow\n")
            })
            .to_string();
            return (200, "OK", vec![json_ct, inst], body.into_bytes());
        }
        if let Some(asset) = req.path.strip_prefix("/api/desktop-updates/v0.81.0/direct/") {
            let (size, digest) = if asset == names_host.archive {
                (zip_len, Some(format!("sha256:{zip_sha_host}")))
            } else if asset == names_host.manifest {
                (manifest_len, Some(format!("sha256:{manifest_sha_host}")))
            } else if asset == names_host.checksums {
                (checksums_len, None)
            } else {
                return (404, "Not Found", vec![json_ct, inst], b"{}".to_vec());
            };
            let body = json!({
                "name": asset,
                "url": format!("{cdn_origin_host}/cdn/{asset}"),
                "size": size,
                "digest": digest,
            })
            .to_string();
            return (200, "OK", vec![json_ct, inst], body.into_bytes());
        }
        if req.path == "/api/host-app-update" {
            let body = json!({
                "instanceId": "inst-42",
                "backendVersion": "0.80.0",
                "available": true
            })
            .to_string();
            return (200, "OK", vec![json_ct, inst], body.into_bytes());
        }
        if req.path == "/api/host-app-update-policy" {
            let body = json!({
                "instanceId": "inst-42",
                "available": true,
                "enabled": false
            })
            .to_string();
            return (200, "OK", vec![json_ct, inst], body.into_bytes());
        }
        (404, "Not Found", vec![json_ct, inst], b"{}".to_vec())
    });

    // 5. Exercise real headless Rune Settings -> Updates UI (check -> download -> confirm).
    let work_dir = scratch.path().join("updates-work");
    let marker_file = scratch.path().join("relaunched-version.txt");
    let env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::LinuxX64,
        target: detect_linux_target_for_exe(&old_exe).unwrap(),
        work_dir: work_dir.clone(),
        manual_reason: None,
        verification_summary:
            "SHA-256 checksum and release manifest verified (Linux packages are not code-signed)."
                .into(),
        test_cdn_origin: Some(cdn_origin),
        test_relaunch_cmd: Some(vec![
            "/bin/sh".into(),
            "-c".into(),
            "TOT_TEST_MARKER=\"$2\" \"$1\"".into(),
            "tot-test-relaunch".into(),
            old_exe.to_string_lossy().into_owned(),
            marker_file.to_string_lossy().into_owned(),
        ]),
    };

    let client = DesktopClient::new(&host_origin, "inst-42", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(client, appearance, env.clone());
    surfaces.open(DesktopSurface::Settings);
    surfaces.select_settings_tab(SettingsTab::Updates);

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            super::view(
                s,
                |st| &st.surfaces,
                |st| &mut st.surfaces,
                &c,
                false,
                &Default::default(),
                0.,
            )
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(1. / 60.);

    // Explicit control: Check button present; Download/Install NOT started automatically.
    assert!(has_key(&rt, "client-updates-check"));
    assert!(!has_key(&rt, "client-updates-download"));
    assert!(!has_key(&rt, "client-updates-install"));

    // Step A: User clicks Check for updates.
    click_key(&mut rt, "client-updates-check");
    pump_until(&mut rt, |s| {
        matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Available { .. })
    });
    assert!(has_key(&rt, "client-updates-download"));
    assert!(has_key(&rt, "client-updates-notes"));
    assert!(!has_key(&rt, "client-updates-install"));

    // A newer release appears after the user saw the original offer.
    assert!(matches!(&rt.state.surfaces.client_update_phase,
        ClientUpdatePhase::Available { offer, .. } if offer.version == "0.80.1"));
    let before_refresh = host_reqs.lock().unwrap().iter().filter(|req| req.path.contains("refresh=1")).count();
    newer_published.store(true, Ordering::SeqCst);

    // Step B: Download refreshes the offer, then stages only the newest release.
    click_key(&mut rt, "client-updates-download");
    pump_until(&mut rt, |s| {
        matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Ready { .. })
    });
    assert!(has_key(&rt, "client-updates-install"));
    assert!(matches!(&rt.state.surfaces.client_update_phase,
        ClientUpdatePhase::Ready { offer, staged } if offer.version == "0.81.0" && staged.version == offer.version));
    let host_reqs = host_reqs.lock().unwrap();
    assert!(host_reqs.iter().filter(|req| req.path.contains("refresh=1")).count() > before_refresh);
    assert!(!host_reqs.iter().any(|req| req.path.contains("/v0.80.1/direct/")));
    drop(host_reqs);

    // Verify ZERO credentials or host headers leaked to CDN!
    for req in cdn_reqs.lock().unwrap().iter() {
        assert!(!req.headers.contains_key("authorization"), "Authorization leaked to CDN!");
        assert!(!req.headers.contains_key("cookie"), "Cookie leaked to CDN!");
        assert!(!req.headers.contains_key("x-tot-instance"), "x-tot-instance leaked to CDN!");
    }
    // Verify 401 retry happened once.
    assert_eq!(archive_hits.load(Ordering::SeqCst), 2);

    // Running v0.80.0 on disk is still untouched before Install!
    let pre_ver = Command::new(&old_exe).arg("--version").output().unwrap();
    assert_eq!(String::from_utf8_lossy(&pre_ver.stdout).trim(), "tot-rune 0.80.0");

    // Exercise the helper with a dummy exiting PID rather than installing against the test runner.
    assert!(!has_key(&rt, "client-updates-install-confirm-confirm"));
    assert!(!rt.state.surfaces.pending_quit);
    let staged = match &rt.state.surfaces.client_update_phase {
        ClientUpdatePhase::Ready { staged, .. } => staged.clone(),
        other => panic!("expected Ready, got {other:?}"),
    };
    let mut dummy = Command::new("/bin/sh")
        .args(["-c", "sleep 0.2"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    start_update_helper(&env, &staged, dummy.id()).unwrap();
    let _ = dummy.wait();

    // Wait for helper to finish swap + relaunch and write result.
    let result_file = work_dir.join("last-update.txt");
    wait_for_file(&result_file, Duration::from_secs(10));
    wait_for_file(&marker_file, Duration::from_secs(5));

    // Verify the updated executable launches and reports v0.81.0!
    let post_ver = Command::new(&old_exe).arg("--version").output().unwrap();
    assert!(post_ver.status.success());
    assert_eq!(
        String::from_utf8_lossy(&post_ver.stdout).trim(),
        "tot-rune 0.81.0"
    );
    assert_eq!(fs::read_to_string(&marker_file).unwrap().trim(), "0.81.0");
    assert!(app_dir.join("resources/app/host/bin/tot-host").is_file());
    assert!(!app_dir.join("resources/app/host/bin/node").exists());
    let release_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(app_dir.join("tot-release.json")).unwrap())
            .unwrap();
    assert_eq!(release_json["version"], "0.81.0");

    // Verify outcome consumption & clean state preservation.
    assert_eq!(
        consume_last_update_result(&work_dir),
        Some(LastUpdateOutcome::Succeeded("0.81.0".into()))
    );
    assert_eq!(consume_last_update_result(&work_dir), None);
    assert_eq!(fs::read_to_string(&config_file).unwrap(), saved_conn);
    assert_eq!(fs::read_to_string(&host_store_file).unwrap(), saved_identity);
}

// ---------------------------------------------------------------------------
// 5. Rollback on relaunch failure
// ---------------------------------------------------------------------------

#[test]
fn update_helper_rolls_back_on_relaunch_failure_and_reports_honestly() {
    if TargetPlatform::current() != TargetPlatform::LinuxX64 {
        return;
    }
    let scratch = ScratchDir::new("rollback");
    let install_root = scratch.path().join("install");
    let app_dir = install_root.join("Tot-linux-x64");
    fs::create_dir_all(app_dir.join("resources")).unwrap();
    let old_exe = app_dir.join("tot");
    compile_test_elf(&old_exe, "0.80.0");
    fs::write(
        app_dir.join("resources/tot-release.json"),
        json!({ "version": "0.80.0" }).to_string(),
    )
    .unwrap();

    let stage_dir = install_root.join(".Tot-update-rollback-test");
    let staged_app = stage_dir.join("Tot-linux-x64");
    fs::create_dir_all(staged_app.join("resources")).unwrap();
    compile_test_elf(&staged_app.join("tot"), "0.81.0");

    let work_dir = scratch.path().join("work");
    let env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::LinuxX64,
        target: detect_linux_target_for_exe(&old_exe).unwrap(),
        work_dir: work_dir.clone(),
        manual_reason: None,
        verification_summary: "test".into(),
        test_cdn_origin: None,
        // Simulate new binary failing to open/launch!
        test_relaunch_cmd: Some(vec!["/bin/sh".into(), "-c".into(), "exit 1".into()]),
    };
    let staged = StagedUpdate {
        version: "0.81.0".into(),
        snapshot_commit: None,
        stable_return: None,
        stage_dir,
        staged_payload: staged_app,
        payload_is_dir: true,
        verified_summary: "test".into(),
    };

    let mut dummy = Command::new("/bin/sh")
        .args(["-c", "sleep 0.1"])
        .spawn()
        .unwrap();
    start_update_helper(&env, &staged, dummy.id()).unwrap();
    let _ = dummy.wait();

    wait_for_file(&work_dir.join("last-update.txt"), Duration::from_secs(10));

    // Must have rolled back to v0.80.0!
    let ver = Command::new(&old_exe).arg("--version").output().unwrap();
    assert_eq!(String::from_utf8_lossy(&ver.stdout).trim(), "tot-rune 0.80.0");
    assert!(!staged.stage_dir.exists(), "rollback must remove the rejected update");

    match consume_last_update_result(&work_dir) {
        Some(LastUpdateOutcome::Failed(msg)) => {
            assert!(
                msg.contains("previous version was restored"),
                "expected rollback notice, got: {msg}"
            );
        }
        other => panic!("expected Failed outcome, got {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// 6. macOS support checks, honest manual-only UI, and bundle swap/rollback fixture
// ---------------------------------------------------------------------------

#[test]
fn mac_update_support_ui_and_bundle_swap_fixture() {
    let scratch = ScratchDir::new("mac-fixture");

    // Support checks for translocated, read-only /Volumes, symlink, and valid writable bundle.
    assert!(mac_update_support(Path::new("/Volumes/Tot/Tot.app")).is_err());
    assert!(
        mac_update_support(Path::new(
            "/private/var/folders/xx/AppTranslocation/1234/d/Tot.app"
        ))
        .is_err()
    );
    let mac_apps = scratch.path().join("Applications");
    let app_bundle = mac_apps.join("Tot.app");
    fs::create_dir_all(app_bundle.join("Contents/MacOS")).unwrap();
    fs::create_dir_all(app_bundle.join("Contents/Resources")).unwrap();
    fs::write(app_bundle.join("Contents/Resources/tot-release.json"), r#"{"version":"0.80.0"}"#)
        .unwrap();
    mac_update_support(&app_bundle).unwrap();

    #[cfg(unix)]
    {
        let link = mac_apps.join("Linked.app");
        std::os::unix::fs::symlink(&app_bundle, &link).unwrap();
        assert!(mac_update_support(&link).is_err());
    }

    // Manual-only Mac environment (e.g. translocated) shows Open release, never Download update.
    let work_dir = scratch.path().join("mac-work");
    let manual_env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::DarwinArm64,
        target: InstallTarget::ManualOnly,
        work_dir: work_dir.clone(),
        manual_reason: Some(
            "Tot is running from a temporary or read-only location. Move Tot.app to your Applications folder, reopen it, then update."
                .into(),
        ),
        verification_summary: "Developer ID signed app · Code signature, manifest, and SHA-256 verified.".into(),
        test_cdn_origin: None,
        test_relaunch_cmd: None,
    };
    let client = DesktopClient::new("http://127.0.0.1:4317", "inst-1", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(client, appearance, manual_env);
    surfaces.open(DesktopSurface::Settings);
    surfaces.select_settings_tab(SettingsTab::Updates);
    surfaces.client_update_phase = ClientUpdatePhase::Available {
        offer: ClientUpdateOffer {
            version: "0.81.0".into(),
            snapshot: None,
            returning_to_stable: false,
            release_url: "https://github.com/hapwi/tot/releases/tag/v0.81.0".into(),
            history: Default::default(),
        },
        checked_at_ms: 1,
    };

    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            super::view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(1. / 60.);
    assert!(has_key(&rt, "client-updates-open-release"));
    assert!(!has_key(&rt, "client-updates-download"));

    // Exercise macOS `Tot.app` directory swap helper using scratch bundle fixture.
    let stage_dir = mac_apps.join(".Tot-update-mac-test");
    let staged_app = stage_dir.join("Tot.app");
    fs::create_dir_all(staged_app.join("Contents/MacOS")).unwrap();
    fs::create_dir_all(staged_app.join("Contents/Resources")).unwrap();
    fs::write(staged_app.join("Contents/Resources/tot-release.json"), r#"{"version":"0.81.0"}"#)
        .unwrap();

    let marker = scratch.path().join("mac-relaunch.txt");
    let mac_env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::DarwinArm64,
        target: InstallTarget::MacApp {
            app_path: app_bundle.clone(),
            developer_id_signed: true,
        },
        work_dir: work_dir.clone(),
        manual_reason: None,
        verification_summary: "Developer ID signed".into(),
        test_cdn_origin: None,
        test_relaunch_cmd: Some(vec![
            "/bin/sh".into(),
            "-c".into(),
            "cat \"$1/Contents/Resources/tot-release.json\" > \"$2\"".into(),
            "mac-open".into(),
            app_bundle.to_string_lossy().into_owned(),
            marker.to_string_lossy().into_owned(),
        ]),
    };
    let staged = StagedUpdate {
        version: "0.81.0".into(),
        snapshot_commit: None,
        stable_return: None,
        stage_dir,
        staged_payload: staged_app,
        payload_is_dir: true,
        verified_summary: "Verified Developer ID signature".into(),
    };
    let mut dummy = Command::new("/bin/sh").args(["-c", "sleep 0.1"]).spawn().unwrap();
    start_update_helper(&mac_env, &staged, dummy.id()).unwrap();
    let _ = dummy.wait();

    wait_for_file(&work_dir.join("last-update.txt"), Duration::from_secs(10));
    wait_for_file(&marker, Duration::from_secs(5));
    assert_eq!(
        fs::read_to_string(&marker).unwrap().trim(),
        r#"{"version":"0.81.0"}"#
    );
    assert_eq!(
        consume_last_update_result(&work_dir),
        Some(LastUpdateOutcome::Succeeded("0.81.0".into()))
    );
}

// ---------------------------------------------------------------------------
// 7. Auth scope boundary: read-only paired client can update local app, not host
// ---------------------------------------------------------------------------

#[test]
fn read_only_paired_client_can_check_local_update_but_cannot_update_host() {
    let read_only = DesktopClient::new(
        "https://tot.example",
        "inst-1",
        "tok-1",
        None,
        Some(&["read".to_owned()]),
    )
    .unwrap();
    assert!(read_only.scopes().can_read);
    assert!(!read_only.scopes().can_manage_limits);
    // Remote host update stays blocked without full control.
    assert!(read_only.start_host_update("inst-1", "0.81.0").is_err());

    // Local client check button is enabled for read-only paired devices.
    let scratch = ScratchDir::new("scope");
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::LinuxX64,
        target: InstallTarget::ManualOnly,
        work_dir: scratch.path().join("work"),
        manual_reason: Some("Manual".into()),
        verification_summary: "test".into(),
        test_cdn_origin: None,
        test_relaunch_cmd: None,
    };
    let mut surfaces = DesktopSurfacesState::with_stores(read_only, appearance, env);
    surfaces.open(DesktopSurface::Settings);
    surfaces.select_settings_tab(SettingsTab::Updates);
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            super::view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 1200.),
        Env::new(false, 1.),
    );
    rt.frame(1. / 60.);
    assert!(has_key(&rt, "client-updates-check"));
}

// ---------------------------------------------------------------------------
// 8. Linux AppImage installs: detection, manifest binding, swap, relaunch and rollback
// ---------------------------------------------------------------------------

/// `scripts/release-build.ts` APP_RUN_SCRIPT.
const APP_RUN_SCRIPT: &str =
    "#!/bin/sh\nset -eu\nAPPDIR=\"${APPDIR:-$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)}\"\nexec \"$APPDIR/tot\" \"$@\"\n";

/// `src/desktop-support/appimage-launcher.ts` appImageLauncher(image, cache), as `scripts/desktop-install.ts` writes it.
fn installer_appimage_launcher(image: &Path, cache: &Path) -> String {
    let q = |p: &Path| shell_single_quote(p.to_str().unwrap());
    let extracted = cache.join("extracted");
    format!(
        r#"#!/bin/sh
# Tot managed desktop launcher
umask 077
tot_extracted={extracted}
mkdir -p "$tot_extracted" || exit 1
rmdir {cache}/run.* 2>/dev/null
tot_digest=$(md5sum {image} 2>/dev/null | cut -d' ' -f1)
if [ -n "$tot_digest" ] && [ ! -e "$tot_extracted/appimage_extracted_$tot_digest/AppRun" ]; then
  tot_work=$(mktemp -d "$tot_extracted/prepare.XXXXXX") &&
    (cd "$tot_work" && env -u APPIMAGE_EXTRACT_AND_RUN {image} --appimage-extract >/dev/null 2>&1) &&
    mv "$tot_work/squashfs-root" "$tot_extracted/appimage_extracted_$tot_digest"
  [ -n "$tot_work" ] && rm -rf "$tot_work"
fi
(cd "$tot_extracted" && ls -1dt appimage_extracted_* 2>/dev/null | tail -n +3 | while IFS= read -r tot_old; do rm -rf -- "$tot_old"; done) >/dev/null 2>&1 &
exec env -u ELECTRON_RUN_AS_NODE -u APPDIR -u APPIMAGE -u APPIMAGE_EXIT_AFTER_INSTALL -u APPIMAGE_SILENT_INSTALL TMPDIR="$tot_extracted" NO_CLEANUP=1 APPIMAGE_EXTRACT_AND_RUN=1 {image} "$@"
"#,
        extracted = q(&extracted),
        cache = q(cache),
        image = q(image),
    )
}

/// The electron-builder AppImage runtime and mksquashfs that `packNativeAppImage` uses.
fn appimage_tools() -> Option<(PathBuf, PathBuf)> {
    let root = PathBuf::from(std::env::var_os("HOME")?).join(".cache/electron-builder");
    for outer in fs::read_dir(root).ok()?.flatten() {
        if !outer.file_name().to_string_lossy().starts_with("appimage-") {
            continue;
        }
        for inner in fs::read_dir(outer.path()).ok()?.flatten() {
            let runtime = inner.path().join("runtime-x64");
            let mksquashfs = inner.path().join("linux-x64/mksquashfs");
            if runtime.is_file() && mksquashfs.is_file() {
                return Some((runtime, mksquashfs));
            }
        }
    }
    None
}

/// Packs `app_dir` exactly as `packNativeAppImage` does (offset squashfs + runtime header).
fn pack_appimage(tools: &(PathBuf, PathBuf), app_dir: &Path, out: &Path) {
    let (runtime, mksquashfs) = tools;
    let runtime_bytes = fs::read(runtime).unwrap();
    let status = Command::new(mksquashfs)
        .env("LD_LIBRARY_PATH", mksquashfs.parent().unwrap().join("lib"))
        .arg(app_dir)
        .arg(out)
        .args(["-offset", &runtime_bytes.len().to_string()])
        .args(["-all-root", "-noappend", "-no-progress", "-quiet", "-no-xattrs", "-no-fragments"])
        .status()
        .unwrap();
    assert!(status.success(), "mksquashfs failed");
    let mut file = fs::OpenOptions::new().write(true).open(out).unwrap();
    file.write_all(&runtime_bytes).unwrap();
    drop(file);
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(out, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A Tot executable that passes the staged `--version` check but exits with an error whenever the
/// AppImage runtime starts it (the runtime sets `APPIMAGE`), like a release that crashes at launch.
fn compile_failing_in_appimage_elf(out_path: &Path, version: &str) {
    let src_path = out_path.with_extension("c");
    fs::write(
        &src_path,
        format!(
            "#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nint main(int argc, char **argv) {{\n  if (getenv(\"APPIMAGE\")) return 3;\n  if (argc > 1 && strcmp(argv[1], \"--version\") == 0) {{ printf(\"tot-rune %s\\n\", \"{version}\"); return 0; }}\n  return 0;\n}}\n"
        ),
    )
    .unwrap();
    assert!(Command::new("cc").arg(&src_path).arg("-o").arg(out_path).status().unwrap().success());
    let _ = fs::remove_file(&src_path);
}

fn make_app_dir(dir: &Path, version: &str, failing: bool) {
    write_linux_host_fixture(dir, version);
    if failing {
        compile_failing_in_appimage_elf(&dir.join("tot"), version);
    } else {
        compile_test_elf(&dir.join("tot"), version);
    }
    fs::write(
        dir.join("tot-release.json"),
        json!({ "product": "Tot", "version": version, "platform": "linux", "arch": "x64" }).to_string(),
    )
    .unwrap();
    fs::write(dir.join("resources/app/icon.png"), b"icon").unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::write(dir.join("AppRun"), APP_RUN_SCRIPT).unwrap();
    fs::set_permissions(dir.join("AppRun"), fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(dir.join("tot.desktop"), "[Desktop Entry]\nName=Tot\nExec=AppRun %U\nType=Application\nIcon=tot\nCategories=Development;IDE;\n").unwrap();
    fs::write(dir.join("tot.png"), b"icon").unwrap();
    fs::write(dir.join(".DirIcon"), b"icon").unwrap();
}

struct AppImageFixture {
    /// `$XDG_DATA_HOME/tot-desktop/app-*/Tot.AppImage` as installed by desktop-install.
    installed: PathBuf,
    launcher: PathBuf,
    home: PathBuf,
    good: PathBuf,
    broken: PathBuf,
}

/// Uses fixtures from the real TypeScript packer and installer when `TOT_APPIMAGE_E2E_FIXTURES`
/// names them (`install.json` from installDesktop with `home`, plus `new.AppImage`, `broken.AppImage`);
/// otherwise builds the same layout here.
fn appimage_fixture(scratch: &Path) -> Option<AppImageFixture> {
    if let Some(dir) = std::env::var_os("TOT_APPIMAGE_E2E_FIXTURES").map(PathBuf::from) {
        let install: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("install.json")).unwrap()).unwrap();
        let installed = PathBuf::from(install["destination"].as_str().unwrap()).join("Tot.AppImage");
        return Some(AppImageFixture {
            installed: fs::canonicalize(installed).unwrap(),
            launcher: PathBuf::from(install["launcher"].as_str().unwrap()),
            home: dir.join("home"),
            good: dir.join("new.AppImage"),
            broken: dir.join("broken.AppImage"),
        });
    }
    let Some(tools) = appimage_tools() else {
        eprintln!("skipping AppImage e2e: electron-builder AppImage tools are not cached");
        return None;
    };
    let build = scratch.join("build");
    for (name, version, failing) in [
        ("old", "0.80.0", false),
        ("new", "0.81.0", false),
        ("broken", "0.81.0", true),
    ] {
        make_app_dir(&build.join(name), version, failing);
        pack_appimage(&tools, &build.join(name), &build.join(format!("{name}.AppImage")));
    }
    let home = scratch.join("home");
    let destination = home.join(".local/share/tot-desktop/app-test");
    fs::create_dir_all(destination.join("resources/app")).unwrap();
    fs::copy(build.join("old.AppImage"), destination.join("Tot.AppImage")).unwrap();
    fs::write(destination.join("resources/app/icon.png"), b"icon").unwrap();
    let installed = fs::canonicalize(destination.join("Tot.AppImage")).unwrap();
    let launcher = home.join(".local/bin/tot-desktop");
    fs::create_dir_all(launcher.parent().unwrap()).unwrap();
    fs::write(
        &launcher,
        installer_appimage_launcher(&installed, &home.join(".cache/tot-desktop/tmp")),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&launcher, fs::Permissions::from_mode(0o755)).unwrap();
    Some(AppImageFixture {
        installed,
        launcher,
        home,
        good: build.join("new.AppImage"),
        broken: build.join("broken.AppImage"),
    })
}

/// Unpacks the installed image the way the launcher's extract-and-run start does and returns the
/// running executable inside that writable cache copy.
fn simulate_running_appimage(image: &Path, home: &Path) -> (PathBuf, PathBuf) {
    let extracted = home.join(".cache/tot-desktop/tmp/extracted");
    let work = extracted.join(format!("prepare.{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&work).unwrap();
    let status = Command::new(image)
        .arg("--appimage-extract")
        .current_dir(&work)
        .env_remove("APPIMAGE_EXTRACT_AND_RUN")
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success());
    let appdir = extracted.join(format!("appimage_extracted_{}", uuid::Uuid::new_v4().simple()));
    fs::rename(work.join("squashfs-root"), &appdir).unwrap();
    let _ = fs::remove_dir_all(&work);
    (appdir.join("tot"), appdir)
}

fn appimage_release(image: &Path, version: &str) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let names = asset_names(version, TargetPlatform::LinuxX64).unwrap();
    let bytes = fs::read(image).unwrap();
    let scratch = ScratchDir::new("appimage-release");
    let unpack = scratch.path();
    assert!(
        Command::new(image)
            .arg("--appimage-extract")
            .current_dir(unpack)
            .env_remove("APPIMAGE_EXTRACT_AND_RUN")
            .stdout(Stdio::null())
            .status()
            .unwrap()
            .success()
    );
    let exe_sha = sha256_file(&unpack.join("squashfs-root/tot")).unwrap();
    let zip_sha = "c".repeat(64);
    let mut manifest: serde_json::Value = serde_json::from_str(&sample_manifest_json(
        version,
        "linux",
        "x64",
        &names.archive,
        &zip_sha,
        &exe_sha,
        "No application signing performed",
    ))
    .unwrap();
    manifest["appImage"] = json!(appimage_asset_name(version));
    manifest["appImageSha256"] = json!(sha256_file(image).unwrap());
    manifest["appImageSize"] = json!(bytes.len());
    let manifest_bytes = manifest.to_string().into_bytes();
    let manifest_path = unpack.join("m.json");
    fs::write(&manifest_path, &manifest_bytes).unwrap();
    let checksums = format!(
        "{zip_sha}  {}\n{}  {}\n",
        names.archive,
        sha256_file(&manifest_path).unwrap(),
        names.manifest
    );
    (manifest_bytes, checksums.into_bytes(), bytes)
}

type ReleaseAssets = Arc<Mutex<(Vec<u8>, Vec<u8>, Vec<u8>)>>;

fn spawn_release_servers(version: &'static str, assets: ReleaseAssets) -> (String, String, Arc<Mutex<Vec<RecordedReq>>>) {
    let names = asset_names(version, TargetPlatform::LinuxX64).unwrap();
    let image_name = appimage_asset_name(version);
    let pick = {
        let names = names.clone();
        let image_name = image_name.clone();
        move |assets: &ReleaseAssets, asset: &str| -> Option<Vec<u8>> {
            let a = assets.lock().unwrap();
            if asset == names.manifest {
                Some(a.0.clone())
            } else if asset == names.checksums {
                Some(a.1.clone())
            } else if asset == image_name {
                Some(a.2.clone())
            } else {
                None
            }
        }
    };
    let cdn_assets = assets.clone();
    let cdn_pick = pick.clone();
    let (cdn_origin, cdn_reqs) = spawn_http_server(move |req| {
        match req.path.strip_prefix("/cdn/").and_then(|a| cdn_pick(&cdn_assets, a)) {
            Some(body) => (200, "OK", vec![], body),
            None => (404, "Not Found", vec![], Vec::new()),
        }
    });
    let cdn = cdn_origin.clone();
    let (host_origin, _) = spawn_http_server(move |req| {
        let inst = ("x-tot-instance".into(), "inst-42".into());
        let json_ct = ("Content-Type".into(), "application/json".into());
        if req.path.starts_with("/api/desktop-updates?") {
            let body = json!({
                "available": true,
                "version": version,
                "releaseUrl": format!("https://github.com/hapwi/tot/releases/tag/v{version}"),
                "notes": format!("## {version}\n- AppImage update\n"),
            });
            return (200, "OK", vec![json_ct, inst], body.to_string().into_bytes());
        }
        let prefix = format!("/api/desktop-updates/v{version}/direct/");
        if let Some(asset) = req.path.strip_prefix(&prefix)
            && let Some(body) = pick(&assets, asset)
        {
            let ticket = json!({
                "name": asset,
                "url": format!("{cdn}/cdn/{asset}"),
                "size": body.len(),
                "digest": format!("sha256:{}", hex_digest(&body)),
            });
            return (200, "OK", vec![json_ct, inst], ticket.to_string().into_bytes());
        }
        (404, "Not Found", vec![json_ct, inst], b"{}".to_vec())
    });
    (host_origin, cdn_origin, cdn_reqs)
}

fn hex_digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn wait_for_outcome(work_dir: &Path, install_dir: &Path, want_prefix: &str) -> String {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(20) {
        let text = fs::read_to_string(work_dir.join("last-update.txt")).unwrap_or_default();
        let settled = fs::read_dir(install_dir).unwrap().flatten().all(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            !n.contains(".update-backup-") && !n.starts_with(".Tot-update-")
        });
        if text.starts_with(want_prefix) && settled {
            return text;
        }
        thread::sleep(Duration::from_millis(50));
    }
    panic!(
        "timed out waiting for {want_prefix}: {:?}",
        fs::read_to_string(work_dir.join("last-update.txt"))
    );
}

#[test]
fn appimage_detection_never_targets_the_mount_or_extracted_copy() {
    if TargetPlatform::current() != TargetPlatform::LinuxX64 {
        return;
    }
    let scratch = ScratchDir::new("appimage-detect");
    let Some(fx) = appimage_fixture(scratch.path()) else {
        return;
    };
    assert_eq!(
        fs::read_to_string(&fx.launcher).unwrap(),
        installer_appimage_launcher(&fx.installed, &fx.home.join(".cache/tot-desktop/tmp")),
        "test launcher must match desktop-install's appImageLauncher output"
    );
    let (exe, appdir) = simulate_running_appimage(&fx.installed, &fx.home);
    let ctx = AppImageContext {
        appimage: Some(fx.installed.clone()),
        appdir: Some(appdir.clone()),
        home: Some(fx.home.clone()),
    };
    assert_eq!(
        detect_linux_target(&exe, &ctx).unwrap(),
        InstallTarget::LinuxAppImage {
            image_path: fx.installed.clone(),
            launcher: Some(fx.launcher.clone()),
        }
    );
    // The extracted copy is writable and carries tot-release.json; it must never be the target.
    assert!(detect_linux_target_for_exe(&exe).is_err());
    assert!(
        detect_linux_target(&exe, &AppImageContext { appimage: None, ..ctx.clone() }).is_err()
    );
    // A FUSE mount path is recognised even without APPDIR.
    assert!(detect_linux_target_for_exe(Path::new("/tmp/.mount_TotAbc/tot")).is_err());
    // APPIMAGE pointing into the AppDir, through a symlink, or at a non-AppImage is refused.
    let inside = AppImageContext { appimage: Some(appdir.join("tot")), ..ctx.clone() };
    assert!(detect_linux_target(&exe, &inside).is_err());
    let link = scratch.path().join("Linked.AppImage");
    std::os::unix::fs::symlink(&fx.installed, &link).unwrap();
    let linked = AppImageContext { appimage: Some(link), ..ctx.clone() };
    assert!(detect_linux_target(&exe, &linked).is_err());
    let plain = scratch.path().join("Plain.AppImage");
    compile_test_elf(&plain, "0.80.0");
    let not_image = AppImageContext { appimage: Some(plain), ..ctx.clone() };
    assert!(detect_linux_target(&exe, &not_image).unwrap_err().contains("type 2 AppImage"));
    // An unrelated or foreign launcher is not used for relaunch.
    assert_eq!(managed_appimage_launcher(&fx.installed, Some(scratch.path())), None);
    assert_eq!(managed_appimage_launcher(&fx.good, Some(&fx.home)), None);
    assert_eq!(
        appimage_relaunch_command(&fx.installed, Some(&fx.launcher)),
        vec![fx.launcher.to_string_lossy().into_owned()]
    );
    let direct = appimage_relaunch_command(&fx.installed, None);
    assert_eq!(direct.last().unwrap(), &fx.installed.to_string_lossy().into_owned());
    assert!(direct.windows(2).any(|w| w == ["-u", "APPIMAGE"]));
}

#[test]
fn appimage_manifest_binds_name_digest_and_size() {
    let base: serde_json::Value = serde_json::from_str(&sample_manifest_json(
        "0.81.0", "linux", "x64", "Tot-0.81.0-linux-x64.zip", &"a".repeat(64), &"b".repeat(64), "none",
    ))
    .unwrap();
    let with = |patch: serde_json::Value| -> ReleaseManifest {
        let mut m = base.clone();
        for (k, v) in patch.as_object().unwrap() {
            m[k] = v.clone();
        }
        serde_json::from_value(m).unwrap()
    };
    let ok = with(json!({"appImage": "Tot-0.81.0-linux-x64.AppImage", "appImageSha256": "d".repeat(64), "appImageSize": 42}));
    assert_eq!(
        verify_appimage_manifest(&ok, "0.81.0").unwrap(),
        ("Tot-0.81.0-linux-x64.AppImage".into(), "d".repeat(64), Some(42))
    );
    assert!(verify_appimage_manifest(&with(json!({})), "0.81.0").is_err());
    assert!(verify_appimage_manifest(&with(json!({"appImage": "Tot-0.80.0-linux-x64.AppImage", "appImageSha256": "d".repeat(64)})), "0.81.0").is_err());
    assert!(verify_appimage_manifest(&with(json!({"appImage": "Tot-0.81.0-linux-x64.AppImage", "appImageSha256": "D".repeat(64)})), "0.81.0").is_err());
    assert!(verify_appimage_manifest(&with(json!({"appImage": "Tot-0.81.0-linux-x64.AppImage", "appImageSha256": "d".repeat(64), "appImageSize": 0})), "0.81.0").is_err());
}

#[test]
fn appimage_settings_update_old_to_new_with_failed_update_rollback() {
    if TargetPlatform::current() != TargetPlatform::LinuxX64 {
        return;
    }
    let scratch = ScratchDir::new("appimage-e2e");
    let Some(fx) = appimage_fixture(scratch.path()) else {
        return;
    };
    let install_dir = fx.installed.parent().unwrap().to_path_buf();
    let old_sha = sha256_file(&fx.installed).unwrap();
    let launcher_text = fs::read_to_string(&fx.launcher).unwrap();
    let icon = fs::read(install_dir.join("resources/app/icon.png")).unwrap();

    // Saved connection and host identity stay untouched across both attempts.
    let config_file = fx.home.join(".config/tot-rune/connection.json");
    fs::create_dir_all(config_file.parent().unwrap()).unwrap();
    let saved_conn = r#"{"version":1,"mode":"paired","endpoint":"https://tot.ts.net","instanceId":"inst-42","deviceId":"dev-1","accessToken":"secret-token","scopes":["read"]}"#;
    fs::write(&config_file, saved_conn).unwrap();

    let (exe, appdir) = simulate_running_appimage(&fx.installed, &fx.home);
    let target = detect_linux_target(
        &exe,
        &AppImageContext {
            appimage: Some(fx.installed.clone()),
            appdir: Some(appdir),
            home: Some(fx.home.clone()),
        },
    )
    .unwrap();
    assert!(matches!(&target, InstallTarget::LinuxAppImage { launcher: Some(l), .. } if *l == fx.launcher));

    let assets: ReleaseAssets = Arc::new(Mutex::new(appimage_release(&fx.broken, "0.81.0")));
    let (host_origin, cdn_origin, cdn_reqs) = spawn_release_servers("0.81.0", assets.clone());
    let work_dir = scratch.path().join("updates-work");
    let marker = scratch.path().join("relaunched.txt");
    // Start through the installer's launcher, as the desktop entry does; `--version` keeps the
    // probe headless while still running AppRun and the packaged executable from the image.
    let env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::LinuxX64,
        target,
        work_dir: work_dir.clone(),
        manual_reason: None,
        verification_summary: APPIMAGE_VERIFICATION_SUMMARY.into(),
        test_cdn_origin: Some(cdn_origin),
        test_relaunch_cmd: Some(vec![
            "/bin/sh".into(),
            "-c".into(),
            "\"$1\" --version > \"$2\" 2>&1".into(),
            "tot-relaunch".into(),
            fx.launcher.to_string_lossy().into_owned(),
            marker.to_string_lossy().into_owned(),
        ]),
    };

    let run_settings_update = |env: &ClientUpdateEnvironment, lose_stage: bool| -> StagedUpdate {
        let client = DesktopClient::new(&host_origin, "inst-42", "", None, None).unwrap();
        let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
        let mut surfaces = DesktopSurfacesState::with_stores(client, appearance, env.clone());
        surfaces.open(DesktopSurface::Settings);
        surfaces.select_settings_tab(SettingsTab::Updates);
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                super::view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
            },
            (1100., 1200.),
            Env::new(false, 1.),
        );
        rt.frame(1. / 60.);
        click_key(&mut rt, "client-updates-check");
        pump_until(&mut rt, |s| matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Available { .. }));
        click_key(&mut rt, "client-updates-download");
        pump_until(&mut rt, |s| {
            matches!(
                s.surfaces.client_update_phase,
                ClientUpdatePhase::Ready { .. } | ClientUpdatePhase::Error { .. }
            )
        });
        if lose_stage {
            let ClientUpdatePhase::Ready { staged, .. } = &rt.state.surfaces.client_update_phase else {
                panic!("expected a verified AppImage before simulating a missing stage");
            };
            fs::remove_dir_all(&staged.stage_dir).unwrap();
            click_key(&mut rt, "client-updates-install");
            rt.frame(1. / 60.);
            assert!(has_key(&rt, "client-updates-retry-download"));
            assert_eq!(sha256_file(&fx.installed).unwrap(), old_sha);
            click_key(&mut rt, "client-updates-retry-download");
            pump_until(&mut rt, |s| matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Ready { .. }));
        }
        assert!(has_key(&rt, "client-updates-install"));
        assert!(!has_key(&rt, "client-updates-install-confirm-confirm"));
        match &rt.state.surfaces.client_update_phase {
            ClientUpdatePhase::Ready { staged, .. } => staged.clone(),
            other => panic!("expected Ready, got {other:?}"),
        }
    };
    let apply = |staged: &StagedUpdate| {
        assert!(staged.stage_dir.join("squashfs-root/AppRun").is_file(),
            "the managed launcher should reuse the already verified extraction");
        assert_eq!(staged.staged_payload.parent().unwrap().parent().unwrap(), install_dir);
        let mut dummy = Command::new("/bin/sh").args(["-c", "sleep 0.2"]).spawn().unwrap();
        start_update_helper(&env, staged, dummy.id()).unwrap();
        let _ = dummy.wait();
    };

    // A. Failed update: the new image verifies but cannot start, so the old image is restored.
    let staged = run_settings_update(&env, false);
    assert_eq!(sha256_file(&fx.installed).unwrap(), old_sha, "staging must not touch the install");
    apply(&staged);
    let outcome = wait_for_outcome(&work_dir, &install_dir, "failed");
    assert!(outcome.contains("previous version was restored"), "{outcome}");
    assert_eq!(sha256_file(&fx.installed).unwrap(), old_sha);
    wait_for_file(&marker, Duration::from_secs(10));
    let start = Instant::now();
    while !fs::read_to_string(&marker).unwrap_or_default().contains("tot-rune 0.80.0")
        && start.elapsed() < Duration::from_secs(10)
    {
        thread::sleep(Duration::from_millis(50));
    }
    assert!(fs::read_to_string(&marker).unwrap().contains("tot-rune 0.80.0"));
    assert!(matches!(consume_last_update_result(&work_dir), Some(LastUpdateOutcome::Failed(_))));

    // B. Tampered download: the CDN serves different bytes than the manifest binds.
    {
        let mut a = assets.lock().unwrap();
        *a = appimage_release(&fx.good, "0.81.0");
        a.2 = fs::read(&fx.broken).unwrap();
    }
    let client = DesktopClient::new(&host_origin, "inst-42", "", None, None).unwrap();
    let err = stage_client_update(&client, &env, "0.81.0", &DownloadProgressTracker::default()).unwrap_err();
    assert!(err.contains("AppImage failed its SHA-256"), "{err}");
    assert_eq!(sha256_file(&fx.installed).unwrap(), old_sha);

    // C. Successful update from Settings -> Updates.
    *assets.lock().unwrap() = appimage_release(&fx.good, "0.81.0");
    let staged = run_settings_update(&env, true);
    // The host controller can prepare its own update while Settings has
    // verified files waiting for the user's install confirmation.
    let host_stage = stage_client_update(&client, &env, "0.81.0", &DownloadProgressTracker::default()).unwrap();
    assert_ne!(staged.stage_dir, host_stage.stage_dir);
    assert_eq!(
        sha256_file(&staged.staged_payload).expect("host preparation removed the verified Settings AppImage"),
        sha256_file(&host_stage.staged_payload).unwrap(),
    );
    fs::remove_dir_all(&host_stage.stage_dir).unwrap();
    let _ = fs::remove_file(&marker);
    apply(&staged);
    assert_eq!(wait_for_outcome(&work_dir, &install_dir, "ok").trim(), "ok 0.81.0");
    assert_eq!(sha256_file(&fx.installed).unwrap(), sha256_file(&fx.good).unwrap());
    wait_for_file(&marker, Duration::from_secs(10));
    let start = Instant::now();
    while !fs::read_to_string(&marker).unwrap_or_default().contains("tot-rune 0.81.0")
        && start.elapsed() < Duration::from_secs(10)
    {
        thread::sleep(Duration::from_millis(50));
    }
    assert!(fs::read_to_string(&marker).unwrap().contains("tot-rune 0.81.0"));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(fs::metadata(&fx.installed).unwrap().permissions().mode() & 0o777, 0o755);

    // Launcher, icon, connection and install folder contents are preserved; no zip was fetched.
    assert_eq!(fs::read_to_string(&fx.launcher).unwrap(), launcher_text);
    assert_eq!(fs::read(install_dir.join("resources/app/icon.png")).unwrap(), icon);
    assert_eq!(fs::read_to_string(&config_file).unwrap(), saved_conn);
    let mut left: Vec<String> = fs::read_dir(&install_dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    left.sort();
    assert_eq!(left, vec!["Tot.AppImage".to_owned(), "resources".to_owned()]);
    for req in cdn_reqs.lock().unwrap().iter() {
        assert!(!req.path.ends_with(".zip"), "AppImage update must not download the zip");
        assert!(!req.headers.contains_key("authorization"));
        assert!(!req.headers.contains_key("x-tot-instance"));
    }
}

#[test]
fn mac_developer_id_team_identity_and_provenance() {
    let out = "Executable=/Applications/Tot.app/Contents/MacOS/tot\nIdentifier=com.hapwi.tot\nAuthority=Developer ID Application: Example Dev (ABCDE12345)\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nTeamIdentifier=ABCDE12345\n";
    let id = parse_mac_signing_identity(out).unwrap();
    assert_eq!(id.team_id, "ABCDE12345");
    assert!(parse_mac_signing_identity("Signature=adhoc\nTeamIdentifier=not set\n").is_none());
    assert!(parse_mac_signing_identity(&out.replace("TeamIdentifier=ABCDE12345", "TeamIdentifier=ZZZZZ99999")).is_none());

    let manifest = |signing: &str, notarization: &str| -> ReleaseManifest {
        let mut m: serde_json::Value = serde_json::from_str(&sample_manifest_json(
            "0.81.0", "darwin", "arm64", "Tot-0.81.0-darwin-arm64.zip", &"a".repeat(64), &"b".repeat(64), signing,
        ))
        .unwrap();
        m["notarization"] = json!(notarization);
        serde_json::from_value(m).unwrap()
    };
    verify_mac_release_provenance(&manifest("Developer ID Application: Example Dev (ABCDE12345)", "Notarized and stapled"), &id).unwrap();
    assert!(verify_mac_release_provenance(&manifest("Developer ID Application: Someone Else (ZZZZZ99999)", "Notarized and stapled"), &id).is_err());
    assert!(verify_mac_release_provenance(&manifest("Developer ID Application: Example Dev (ABCDE12345)", "Not performed"), &id).is_err());
    let requirement = mac_requirement_argument(&id.team_id);
    assert!(requirement.starts_with("-R=anchor apple generic "));
    assert!(requirement.contains("identifier \"com.hapwi.tot\""));
    assert!(requirement.contains("certificate leaf[subject.OU] = \"ABCDE12345\""));
}

// ---------------------------------------------------------------------------
// 9. Check for updates keeps the confirmed page steady while a slow check runs
// ---------------------------------------------------------------------------

/// Everything a viewer would see change: position, size, text, opacity, scroll and focus.
fn update_page_frame(rt: &Runtime<HarnessState>, skip_band: [f32; 2], focus: bool) -> Vec<String> {
    rt.elements()
        .into_iter()
        .filter(|el| !el.exiting)
        .filter(|el| !(el.rect[1] >= skip_band[0] && el.rect[1] + el.rect[3] <= skip_band[1]))
        .map(|el| format!("{} {:?} {:?} {:?} {:.2} {:?} {}", el.path, el.key, el.rect, el.text, el.opacity, el.scrolled, focus && el.focused))
        .collect()
}

fn settle_frames(rt: &mut Runtime<HarnessState>) {
    for _ in 0..600 {
        rt.frame(1. / 60.);
        // The download trail loops even when layout has settled.
        if !rt.elements().iter().any(|el| {
            el.moving && !el.key.as_deref().is_some_and(|k| k.starts_with("update-particle-"))
        }) {
            return;
        }
    }
    panic!("layout never settled");
}

#[test]
fn slow_manual_update_check_keeps_confirmed_results_and_frames_steady() {
    let (started, checking) = std::sync::mpsc::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let wait = Mutex::new(wait);
    let hold_next_refresh = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let hold_refresh = hold_next_refresh.clone();
    let (origin, requests) = spawn_http_server(move |req| {
        let inst = ("x-tot-instance".into(), "inst-42".into());
        let json_ct = ("Content-Type".into(), "application/json".into());
        let body = if req.path.starts_with("/api/desktop-updates?") {
            if req.path.contains("refresh=1") && hold_refresh.swap(false, Ordering::SeqCst) {
                started.send(()).unwrap();
                wait.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
            }
            json!({
                "available": true,
                "version": "0.81.0",
                "releaseUrl": "https://github.com/hapwi/tot/releases/tag/v0.81.0",
                "notes": "## 0.81.0\n- Faster native Rune startup\n- Verified self-update flow\n"
            })
        } else if req.path == "/api/host-app-update" {
            json!({ "instanceId": "inst-42", "backendVersion": "0.80.0", "available": true })
        } else if req.path == "/api/host-app-update-policy" {
            json!({ "instanceId": "inst-42", "available": true, "enabled": false })
        } else if req.path == "/api/linked-host-updates" {
            json!([])
        } else {
            return (404, "Not Found", vec![json_ct, inst], b"{}".to_vec());
        };
        (200, "OK", vec![json_ct, inst], body.to_string().into_bytes())
    });
    let scratch = ScratchDir::new("steady-check");
    let env = ClientUpdateEnvironment {
        app_version: "0.80.0".into(),
        platform: TargetPlatform::LinuxX64,
        target: InstallTarget::ManualOnly,
        work_dir: scratch.path().join("work"),
        manual_reason: None,
        verification_summary: "test".into(),
        test_cdn_origin: None,
        test_relaunch_cmd: None,
    };
    let client = DesktopClient::new(&origin, "inst-42", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(client, appearance, env);
    surfaces.open(DesktopSurface::Settings);
    surfaces.select_settings_tab(SettingsTab::Updates);
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            super::view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, false, &Default::default(), 0.)
        },
        (1100., 420.),
        Env::new(false, 1.),
    );
    pump_until(&mut rt, |s| {
        matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Available { .. })
            && s.surfaces.updates_data.is_some()
            && s.surfaces.update_policy.is_some()
            && !s.surfaces.update_check_pending()
    });
    assert!(has_key(&rt, "client-updates-notes-scroll"));
    settle_frames(&mut rt);
    let scroller = rt.elements().into_iter().find(|el| el.key.as_deref() == Some("settings-scroll")).unwrap().rect;
    let card_top = |rt: &Runtime<HarnessState>| rt.elements().into_iter().find(|el| el.key.as_deref() == Some("client-updates-card")).unwrap().rect[1];
    let unscrolled = card_top(&rt);
    rt.pointer_move(scroller[0] + 40., scroller[1] + 40.);
    rt.wheel(scroller[0] + 40., scroller[1] + 40., -60.);
    rt.update(|_, tx| tx.focus("client-updates-notes-scroll", true));
    settle_frames(&mut rt);
    assert!(card_top(&rt) < unscrolled, "the page is scrolled before checking");
    let offer_of = |s: &HarnessState| match &s.surfaces.client_update_phase {
        ClientUpdatePhase::Available { offer, .. } => Some(offer.clone()),
        _ => None,
    };
    let offer = offer_of(&rt.state);
    assert!(offer.is_some());
    let plan_before = rt.state.surfaces.update_plan();
    // An existing offer replaces Check for updates with Download. Reopening
    // Updates refreshes that offer without committing to a download.
    let download = |rt: &Runtime<HarnessState>| rt.elements().into_iter()
        .find(|el| !el.exiting && el.key.as_deref() == Some("client-updates-download")).unwrap();
    let button = download(&rt).rect;
    assert!(!has_key(&rt, "client-updates-check"));
    let band = [button[1] - 1., button[1] + button[3] + 1.];
    let before = update_page_frame(&rt, band, true);
    let before_unfocused = update_page_frame(&rt, band, false);

    let desktop_checks = |r: &Arc<Mutex<Vec<RecordedReq>>>| {
        r.lock().unwrap().iter().filter(|q| q.path.starts_with("/api/desktop-updates?") && q.path.contains("refresh=1")).count()
    };
    let checks_before = desktop_checks(&requests);
    hold_next_refresh.store(true, Ordering::SeqCst);
    rt.update(|s, _| s.surfaces.select_settings_tab(SettingsTab::Updates));
    checking.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(rt.state.surfaces.update_check_pending(), "the check is running");
    let mut pending_frames = 0;
    let start = Instant::now();
    while rt.state.surfaces.update_check_pending() {
        assert!(start.elapsed() < Duration::from_secs(10), "check never finished");
        // Neither reopening again nor pressing the cached offer starts more work.
        if pending_frames == 2 {
            rt.update(|s, _| s.surfaces.select_settings_tab(SettingsTab::Updates));
            click_key(&mut rt, "client-updates-download");
            for key in ["updates-all", "updates-prepare-all", "updates-start-host"] {
                if has_key(&rt, key) { click_key(&mut rt, key); }
            }
        }
        rt.update(|s, _| { s.surfaces.poll(start.elapsed().as_secs_f64()); });
        rt.frame(1. / 60.);
        assert_eq!(offer_of(&rt.state), offer, "the confirmed offer stays during the check");
        assert!(rt.state.surfaces.update_available(), "the sidebar indicator stays during the check");
        assert!(has_key(&rt, "client-updates-notes-scroll"));
        assert!(rt.state.surfaces.update_plan() == plan_before, "the update plan stays during the check");
        let action = download(&rt);
        assert_eq!(action.rect, button, "the download button stays in place");
        assert_eq!(action.label.as_deref(), Some("Download update"));
        assert!(rt.state.surfaces.client_download_after_check.is_none(), "checking alone never queues a download");
        assert!(rt.state.surfaces.fleet.confirm.is_none(), "cached host offers stay inert while checking");
        // Focus stays put until the test's own presses on the inert buttons move it.
        if pending_frames < 2 {
            assert_eq!(update_page_frame(&rt, band, true), before, "frame {pending_frames} changed while checking");
        } else {
            assert_eq!(update_page_frame(&rt, band, false), before_unfocused, "frame {pending_frames} changed while checking");
        }
        pending_frames += 1;
        if pending_frames == 6 {
            release.send(()).unwrap();
        }
        thread::sleep(Duration::from_millis(15));
    }
    assert!(pending_frames >= 6, "the check stays pending until the mock responds");
    rt.update(|s, _| { s.surfaces.poll(start.elapsed().as_secs_f64()); });
    settle_frames(&mut rt);
    assert_eq!(desktop_checks(&requests) - checks_before, 1, "reopening during a pending check reuses it");
    assert!(matches!(rt.state.surfaces.client_update_phase, ClientUpdatePhase::Available { .. }));
    assert_eq!(update_page_frame(&rt, band, false), before_unfocused, "the settled page matches the confirmed one");
    assert_eq!(download(&rt).label.as_deref(), Some("Download update"));
}

#[test]
fn desktop_download_shows_held_release_check_and_recovers_for_retry() {
    let (release, wait) = std::sync::mpsc::channel::<bool>();
    let wait = Mutex::new(wait);
    let (origin, requests) = spawn_http_server(move |req| {
        let headers = vec![
            ("Content-Type".into(), "application/json".into()),
            ("x-tot-instance".into(), "inst-42".into()),
        ];
        if req.path == "/api/desktop-updates?current=1.14.0&refresh=1" {
            if !wait.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap() {
                return (503, "Unavailable", headers, br#"{"error":"Fixture release source unavailable"}"#.to_vec());
            }
            return (200, "OK", headers, br#"{"available":false}"#.to_vec());
        }
        (404, "Not Found", headers, b"{}".to_vec())
    });
    let scratch = ScratchDir::new("held-download");
    let mut surfaces = DesktopSurfacesState::with_stores(
        DesktopClient::new(&origin, "inst-42", "", None, None).unwrap(),
        AppearanceStore::new(None),
        fleet_test_env(scratch.path().join("work"), "1.14.0"),
    );
    surfaces.active = Some(DesktopSurface::Settings);
    surfaces.settings_tab = SettingsTab::Updates;
    let offer = ClientUpdateOffer {
        version: "1.14.1".into(),
        snapshot: None,
        returning_to_stable: false,
        release_url: "https://github.com/hapwi/tot/releases/tag/v1.14.1".into(),
        history: Default::default(),
    };
    surfaces.client_update_phase = ClientUpdatePhase::Available { offer: offer.clone(), checked_at_ms: 0 };
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            rune::col().w_full().h_full().fill(c.panel)
                .child(super::view(s, |st| &st.surfaces, |st| &mut st.surfaces, &c, true, &Default::default(), 0.))
        },
        (360., 700.),
        Env::new(true, 1.),
    );
    settle_frames(&mut rt);
    let element = |rt: &Runtime<HarnessState>, key: &str| rt.elements().into_iter()
        .find(|el| !el.exiting && el.key.as_deref() == Some(key)).unwrap();
    let action = "client-updates-download";
    let before = element(&rt, action).rect;
    assert_eq!(element(&rt, action).label.as_deref(), Some("Download update"));
    click_key(&mut rt, action);
    assert_eq!(element(&rt, action).label.as_deref(), Some("Checking release…"));
    assert_eq!(element(&rt, action).rect, before);
    if let Some(output) = std::env::var_os("TOT_UPDATE_DIALOG_CAPTURES") {
        settle_frames(&mut rt);
        let gpu = rune::render::Gpu::headless();
        let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        let target = rune::render::Offscreen::new(&gpu.device, 360, 700);
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
        rune::render::write_png(&PathBuf::from(output).join("360-held-download.png"), 360, 700,
            &target.read(&gpu.device)).unwrap();
    }
    click_key(&mut rt, action);
    assert!(rt.state.surfaces.desktop_offer_for_notes().is_some_and(|current| current.version == "1.14.1"));
    assert!(!has_key(&rt, "client-updates-progress-track"));
    release.send(false).unwrap();
    pump_until(&mut rt, |s| !s.surfaces.update_check_pending());
    assert!(rt.elements().iter().any(|el| el.role == "alert"
        && el.label.as_deref().is_some_and(|label| label.contains("Fixture release source unavailable"))));

    let retry = "client-updates-retry-download";
    assert_eq!(element(&rt, retry).label.as_deref(), Some("Retry download"));
    click_key(&mut rt, retry);
    assert_eq!(element(&rt, retry).label.as_deref(), Some("Checking release…"));
    release.send(true).unwrap();
    pump_until(&mut rt, |s| matches!(s.surfaces.client_update_phase, ClientUpdatePhase::Current { .. }));
    settle_frames(&mut rt);
    assert!(rt.elements().iter().any(|el| el.role == "status" && el.label.as_deref() == Some("Up to date")));
    assert!(!has_key(&rt, retry));
    let requests = requests.lock().unwrap();
    assert_eq!(requests.iter().filter(|req| req.path == "/api/desktop-updates?current=1.14.0&refresh=1").count(), 2);
    assert!(requests.iter().all(|req| !req.path.contains("/direct/")));
}

// ---------------------------------------------------------------------------
// 10. Ordered durable fleet updates, recovery verification, no duplicate starts & sidebar UI
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct FleetHttpReq {
    method: String,
    path: String,
    body: String,
}

fn spawn_fleet_http_server<F>(handler: F) -> (String, Arc<Mutex<Vec<FleetHttpReq>>>)
where
    F: Fn(&FleetHttpReq) -> (u16, &'static str, Vec<(String, String)>, Vec<u8>) + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let recorded_clone = recorded.clone();
    let handler = Arc::new(handler);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
                continue;
            }
            let mut parts = request_line.split_whitespace();
            let method = parts.next().unwrap_or("GET").to_owned();
            let path = parts.next().unwrap_or("/").to_owned();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                    break;
                }
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        content_len = v.trim().parse().unwrap_or(0);
                    }
                }
            }
            let mut body_buf = vec![0u8; content_len];
            if content_len > 0 {
                let _ = reader.read_exact(&mut body_buf);
            }
            let body = String::from_utf8_lossy(&body_buf).into_owned();
            let req = FleetHttpReq { method, path, body };
            recorded_clone.lock().unwrap().push(req.clone());
            let (status, reason, extra_headers, resp_body) = handler(&req);
            let mut out = stream;
            let mut resp = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
                resp_body.len()
            );
            for (k, v) in extra_headers {
                resp.push_str(&format!("{k}: {v}\r\n"));
            }
            resp.push_str("\r\n");
            let _ = out.write_all(resp.as_bytes());
            let _ = out.write_all(&resp_body);
            let _ = out.flush();
        }
    });
    (format!("http://127.0.0.1:{}", addr.port()), recorded)
}

fn fleet_test_env(work_dir: PathBuf, app_version: &str) -> ClientUpdateEnvironment {
    ClientUpdateEnvironment {
        app_version: app_version.into(),
        platform: TargetPlatform::LinuxX64,
        target: InstallTarget::ManualOnly,
        work_dir,
        manual_reason: None,
        verification_summary: "test".into(),
        test_cdn_origin: None,
        test_relaunch_cmd: None,
    }
}

#[test]
fn download_leaves_assets_untouched_if_freshness_cannot_be_confirmed() {
    for exact in [false, true] {
        let scratch = ScratchDir::new("download-freshness");
        let (origin, requests) = spawn_http_server(move |_| {
            let headers = vec![
                ("Content-Type".into(), "application/json".into()),
                ("X-Tot-Instance".into(), "inst-42".into()),
            ];
            if exact {
                (200, "OK", headers, json!({
                    "available": true,
                    "version": "1.6.0",
                    "releaseUrl": "https://github.com/hapwi/tot/releases/tag/v1.6.0",
                }).to_string().into_bytes())
            } else {
                (503, "Unavailable", headers, b"{\"error\":\"Could not reach the release source\"}".to_vec())
            }
        });
        let mut s = DesktopSurfacesState::with_stores(
            DesktopClient::new(&origin, "inst-42", "", None, None).unwrap(),
            AppearanceStore::new(Some(scratch.path().join("appearance.json"))),
            fleet_test_env(scratch.path().join("updates"), "1.5.0"),
        );
        s.client_update_phase = ClientUpdatePhase::Available {
            offer: ClientUpdateOffer {
                version: "1.5.1".into(),
                snapshot: None,
                returning_to_stable: false,
                release_url: "https://github.com/hapwi/tot/releases/tag/v1.5.1".into(),
                history: Default::default(),
            },
            checked_at_ms: 0,
        };
        s.check_before_client_update_download(exact);
        poll_surfaces_until(&mut s, &mut 0., |s| {
            matches!(s.client_update_phase, ClientUpdatePhase::Error { context: ErrorContext::Download, .. })
        });
        let retained = match &s.client_update_phase {
            ClientUpdatePhase::Error { retained_offer: Some(offer), .. } => &offer.version,
            other => panic!("expected an error with the last confirmed offer, got {other:?}"),
        };
        assert_eq!(retained, if exact { "1.6.0" } else { "1.5.1" });
        let requests = requests.lock().unwrap();
        assert!(requests.iter().any(|req| req.path.starts_with("/api/desktop-updates?") && req.path.contains("refresh=1")));
        assert!(!requests.iter().any(|req| req.path.contains("/direct/")));
    }
}

fn ready_desktop_phase(scratch: &Path, version: &str) -> ClientUpdatePhase {
    let stage_dir = scratch.join(format!("stage-{version}"));
    let staged_payload = stage_dir.join("Tot-linux-x64");
    fs::create_dir_all(&staged_payload).unwrap();
    ClientUpdatePhase::Ready {
        offer: ClientUpdateOffer {
            version: version.into(),
            snapshot: None,
            returning_to_stable: false,
            release_url: format!("https://github.com/hapwi/tot/releases/tag/v{version}"),
            history: Default::default(),
        },
        staged: StagedUpdate {
            version: version.into(),
            snapshot_commit: None,
            stable_return: None,
            stage_dir,
            staged_payload,
            payload_is_dir: true,
            verified_summary: "test".into(),
        },
    }
}

fn poll_surfaces_until(
    surfaces: &mut DesktopSurfacesState,
    clock: &mut f64,
    mut pred: impl FnMut(&DesktopSurfacesState) -> bool,
) {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(10) {
        *clock += 2.0;
        surfaces.poll(*clock);
        if pred(surfaces) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("timed out waiting for fleet state condition");
}

fn sidebar_popover_runtime(surfaces: DesktopSurfacesState) -> Runtime<HarnessState> {
    let mut rt = Runtime::new(
        HarnessState { surfaces },
        |s: &HarnessState, cx| {
            let c = s.surfaces.colors(cx.system_dark());
            if s.surfaces.sidebar_update_open() || s.surfaces.previewing_update() {
                super::fleet::sidebar_update_card(
                    &s.surfaces,
                    |st: &mut HarnessState| &mut st.surfaces,
                    &c,
                    cx.window_size(),
                )
            } else {
                rune::el().size(400., 400.)
            }
        },
        (500., 700.),
        Env::new(false, 1.),
    );
    rt.frame(1. / 60.);
    rt
}

#[test]
fn sidebar_installs_one_ready_desktop_without_a_second_review() {
    let scratch = ScratchDir::new("sidebar-ready");
    let mut surfaces = DesktopSurfacesState::with_stores(
        DesktopClient::new("http://127.0.0.1:1", "sidebar-ready", "", None, None).unwrap(),
        AppearanceStore::new(None),
        fleet_test_env(scratch.path().join("work"), "1.14.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "1.14.1");
    let calls = Arc::new(AtomicUsize::new(0));
    let hook = calls.clone();
    surfaces.fleet.desktop_install_override = Some(Arc::new(move |staged| {
        assert_eq!(staged.version, "1.14.1");
        hook.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }));
    surfaces.hover_update_trigger(true);
    let mut rt = sidebar_popover_runtime(surfaces);
    assert!(rt.elements().iter().any(|el| el.key.as_deref() == Some("sidebar-update-confirm")
        && el.label.as_deref() == Some("Install & relaunch")));
    click_key(&mut rt, "sidebar-update-confirm");
    let s = &mut rt.state.surfaces;
    assert!(s.sidebar_update_open());
    poll_surfaces_until(s, &mut 0., |s| s.pending_quit);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(!s.client_update_confirm_install && s.fleet.confirm.is_none());
    assert!(s.active().is_none());
}

#[test]
fn sidebar_retries_this_desktop_without_opening_settings() {
    let scratch = ScratchDir::new("sidebar-retry");
    let mut surfaces = DesktopSurfacesState::with_stores(
        DesktopClient::new("http://127.0.0.1:1", "inst-42", "", None, None).unwrap(),
        AppearanceStore::new(None),
        fleet_test_env(scratch.path().join("work"), "1.14.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    let ClientUpdatePhase::Ready { offer, staged } = ready_desktop_phase(scratch.path(), "1.14.1") else {
        unreachable!()
    };
    surfaces.client_update_phase = ClientUpdatePhase::Error {
        context: ErrorContext::Install,
        message: "Try the installation again.".into(),
        retained_offer: Some(offer),
        retained_staged: Some(staged),
    };
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    surfaces.fleet.desktop_install_override = Some(Arc::new(move |_| {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }));
    surfaces.fleet.sidebar_open = true;
    let mut rt = sidebar_popover_runtime(surfaces);
    click_key(&mut rt, "sidebar-update-confirm");
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(rt.state.surfaces.pending_quit);
    assert!(!rt.state.surfaces.client_update_confirm_install);
    assert!(rt.state.surfaces.active().is_none());
}

#[test]
fn sidebar_install_confirmation_keeps_actions_visible_with_empty_or_long_notes() {
    use super::update_notes::{NoteSection, UpdateHistory};

    let output = std::env::var_os("TOT_UPDATE_DIALOG_CAPTURES").map(PathBuf::from);
    let gpu = output.as_ref().map(|_| rune::render::Gpu::headless());
    let scratch = ScratchDir::new("sidebar-confirm");
    for (width, height) in [(1100, 734), (320, 390)] {
        let mut surfaces = DesktopSurfacesState::with_stores(
            DesktopClient::new("http://127.0.0.1:1", "inst-42", "", None, None).unwrap(),
            AppearanceStore::new(None),
            fleet_test_env(scratch.path().join("work"), "1.14.0"),
        );
        surfaces.fleet.coordinates_local_host_override = Some(true);
        surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "1.14.1");
        assert_eq!(surfaces.sidebar_ready_version().as_deref(), Some("1.14.1"));
        if let ClientUpdatePhase::Ready { staged, .. } = &mut surfaces.client_update_phase {
            staged.verified_summary = "Verified package signature, integrity, and version.".into();
        }
        surfaces.toggle_sidebar_update_popover();
        let mut rt = Runtime::new(
            HarnessState { surfaces },
            |s: &HarnessState, cx| {
                let c = s.surfaces.colors(cx.system_dark());
                let mut root = rune::col().w_full().h_full().padding(12.).items_start().fill(c.chrome);
                if s.surfaces.sidebar_update_open() || s.surfaces.previewing_update() {
                    root = root.child(fleet::sidebar_update_card(
                        &s.surfaces, |st: &mut HarnessState| &mut st.surfaces,
                        &c, cx.window_size(),
                    ).fill(c.panel).radius(12.).border_gradient(1., c.edge_top, c.edge));
                }
                root
            },
            (width as f32, height as f32),
            Env::new(true, 1.),
        );
        let mut capture = gpu.as_ref().map(|gpu| (
            rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT),
            rune::render::Offscreen::new(&gpu.device, width, height),
        ));
        let mut inspect = |rt: &mut Runtime<HarnessState>, name: &str| {
            settle_frames(rt);
            if let (Some(output), Some(gpu), Some((renderer, target))) = (&output, &gpu, &mut capture) {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
                rune::render::write_png(&output.join(format!("{width}-{name}.png")), width, height,
                    &target.read(&gpu.device)).unwrap();
            }
        };
        inspect(&mut rt, "ready-empty-notes");
        assert!(!rt.elements().iter().any(|el| el.text.as_deref().is_some_and(|t| t.contains("Verified package"))));
        assert!(!has_key(&rt, "sidebar-update-notes"));
        assert!(rt.elements().iter().any(|el| el.role == "dialog" && el.label.as_deref() == Some("Update ready to install")));
        for text in ["1.14.1 · Desktop & host", "Restarting interrupts active runs."] {
            assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some(text)), "{text}");
        }
        rt.update(|s, _| if let ClientUpdatePhase::Ready { offer, .. } = &mut s.surfaces.client_update_phase {
            offer.history = UpdateHistory {
                sections: vec![NoteSection {
                    title: "v1.14.1".into(),
                    date_label: None,
                    notes: Some(SanitizedNotes {
                        bold_prefixes: Vec::new(),
                        items: (1..=12).map(|n| format!("{n}. Project chats keep the latest replies visible while the host reconnects.")).collect(),
                        more: 0,
                        shortened: false,
                    }),
                    full_notes_url: None,
                    shortened: false,
                }],
                ..Default::default()
            };
        });
        inspect(&mut rt, "ready-long-notes");
        let element = |rt: &Runtime<HarnessState>, key: &str| rt.elements().into_iter()
            .find(|el| !el.exiting && el.key.as_deref() == Some(key))
            .unwrap_or_else(|| panic!("missing {key} at {width}×{height}"));
        let warning = rt.elements().into_iter()
            .find(|el| el.text.as_deref() == Some("Restarting interrupts active runs.")).unwrap().rect;
        let notes = element(&rt, "sidebar-update-notes-scroll").rect;
        assert!(warning[1] >= notes[1] + notes[3] - 1.);
        assert!(warning[1] + warning[3] <= element(&rt, "sidebar-update-actions").rect[1] + 1.);
        let install = element(&rt, "sidebar-update-confirm");
        assert_eq!(install.label.as_deref(), Some("Install & relaunch"));
        for key in ["sidebar-update-close", "sidebar-update-confirm"] {
            let [x, y, w, h] = element(&rt, key).rect;
            assert!(x >= 0. && y >= 0. && x + w <= width as f32 && y + h <= height as f32, "{key} at {width}");
        }
        let first_item_y = |rt: &Runtime<HarnessState>| rt.elements().iter()
            .find(|el| el.role == "listitem" && el.label.as_deref().is_some_and(|label| label.starts_with("1. Project chats"))).unwrap().rect[1];
        let check_notes = |rt: &mut Runtime<HarnessState>| {
            let panel = element(rt, "sidebar-update-popover").rect;
            let details = element(rt, "sidebar-update-details").rect;
            let action = rt.state.surfaces.fleet.run.is_none()
                .then(|| element(rt, "sidebar-update-confirm").rect);
            let notes = element(rt, "sidebar-update-notes-scroll");
            assert_eq!(notes.role, "region");
            assert!(notes.rect[3] >= 24. && notes.rect[3] <= 448., "{width}×{height}: {:?}", notes.rect);
            assert!(details[1] + details[3] <= notes.rect[1]);
            let bottom = panel[1] + panel[3];
            assert!(notes.rect[1] + notes.rect[3] + 12. <= action.map_or(bottom, |a| a[1]) + 1.);
            if let Some(a) = action {
                assert!(a[1] + a[3] <= bottom);
            }
            let before = first_item_y(rt);
            rt.wheel(notes.rect[0] + 18., notes.rect[1] + 18., -60.);
            settle_frames(rt);
            let after_wheel = first_item_y(rt);
            assert!(after_wheel < before, "the wheel must scroll the notes at {width}×{height}");
            rt.update(|_, tx| tx.focus("sidebar-update-notes-scroll", true));
            rt.key(rune::KeyEvent { key: rune::Key::PageDown, mods: Default::default() });
            settle_frames(rt);
            assert!(first_item_y(rt) < after_wheel, "Page Down must scroll the notes at {width}×{height}");
            assert_eq!(element(rt, "sidebar-update-details").rect, details);
            if let Some(a) = action {
                assert_eq!(element(rt, "sidebar-update-confirm").rect, a);
            }
        };
        check_notes(&mut rt);
        assert_eq!(element(&rt, "sidebar-update-confirm").rect, install.rect);

        assert!(!rt.elements().iter().any(|el| el.role == "button" && el.label.as_deref() == Some("What’s new")));
        assert!(!has_key(&rt, "sidebar-update-no-remote-clients-note"));
        click_key(&mut rt, "sidebar-update-close");
        assert!(!rt.state.surfaces.sidebar_update_open());
        assert!(matches!(rt.state.surfaces.client_update_phase, ClientUpdatePhase::Ready { .. }));
        assert!(rt.state.surfaces.fleet.run.is_none());
        assert!(!rt.state.surfaces.take_pending_quit());

        let long_history = rt.state.surfaces.desktop_offer_for_notes().unwrap().history.clone();
        rt.update(|s, _| {
            if let ClientUpdatePhase::Ready { offer, .. } = &mut s.surfaces.client_update_phase {
                let section = &mut offer.history.sections[0];
                section.notes.as_mut().unwrap().items = [
                    "Project chats. Keep the latest replies visible while your host reconnects.",
                    "Faster search. Find projects and threads as you type.",
                    "Pull requests. Follow review comments and checks from the conversation.",
                    "Code previews. Read changes with syntax highlighting in light and dark themes.",
                    "Keyboard navigation. Move through release notes with Page Up and Page Down.",
                    "Update details. See which devices will restart before installing.",
                    "Release history. Browse changes since your installed version.",
                ].into_iter().map(String::from).collect();
                section.full_notes_url = Some("https://github.com/hapwi/tot/releases".into());
            }
            s.surfaces.hover_update_trigger(true);
        });
        inspect(&mut rt, "preview");
        assert!(has_key(&rt, "sidebar-update-popover"));
        assert!(has_key(&rt, "sidebar-update-notes-scroll"));
        assert_eq!(element(&rt, "sidebar-update-confirm").label.as_deref(), Some("Install & relaunch"));
        rt.update(|s, _| {
            if let ClientUpdatePhase::Ready { offer, .. } = &mut s.surfaces.client_update_phase {
                offer.history = long_history;
            }
            s.surfaces.hover_update_preview(true);
            s.surfaces.hover_update_trigger(false);
            assert!(s.surfaces.previewing_update());
            s.surfaces.hover_update_preview(false);
            assert!(!s.surfaces.previewing_update());
            s.surfaces.fleet.run = Some(serde_json::from_value(json!({
                "id": "fixture", "origin": "fixture", "instance_id": "fixture", "started_at_ms": 0,
                "connected_host": { "target": { "instance": "fixture", "name": "Fixture (host)", "version": "1.14.1" },
                    "status": "Waiting", "started_at_ms": 0 },
                "desktop": { "version": "1.14.1", "coordinates_local_host": false,
                    "status": { "Running": { "detail": "Downloading", "progress": 45,
                        "request_id": null, "ambiguous_start": false } }, "started_at_ms": 0 }
            })).unwrap());
            s.surfaces.toggle_sidebar_update_popover();
        });
        inspect(&mut rt, "updating-long-notes");
        assert!(rt.elements().iter().any(|el| el.role == "dialog" && el.label.as_deref() == Some("Updating Tot")));
        let details = element(&rt, "sidebar-update-details").rect;
        let progress = element(&rt, "update-step-progress").rect;
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.text.as_deref() == Some("Waiting")));
        assert!(!elements.iter().any(|el| el.text.as_deref().is_some_and(|t| t.starts_with("Downloading"))));
        let percent = elements.iter().find(|el| el.text.as_deref() == Some("45%")).unwrap().rect;
        assert!(percent[1] >= progress[1] && percent[1] + percent[3] <= progress[1] + progress[3]);
        assert!(progress[1] + progress[3] <= details[1] + details[3], "hidden desktop progress at {width}");
        let start = element(&rt, "update-progress-fill").rect[2];
        rt.update(|s, _| {
            let desktop = s.surfaces.fleet.run.as_mut().unwrap().desktop.as_mut().unwrap();
            if let super::fleet::StepStatus::Running { progress, .. } = &mut desktop.status {
                *progress = Some(65);
            }
        });
        for _ in 0..5 { rt.frame(1. / 60.); }
        let intermediate = element(&rt, "update-progress-fill").rect[2];
        settle_frames(&mut rt);
        let end = element(&rt, "update-progress-fill").rect[2];
        assert!(start < intermediate && intermediate < end, "progress snapped: {start}, {intermediate}, {end}");
        assert!((end - progress[2] * 0.65).abs() < 1.);
        check_notes(&mut rt);
        inspect(&mut rt, "updating-scrolled-notes");
        rt.update(|s, _| {
            s.surfaces.fleet.run = None;
            s.surfaces.fleet.peers_error = Some("Couldn’t check linked computers.".into());
            s.surfaces.client_update_phase = ClientUpdatePhase::Installing { version: "1.14.1".into() };
        });
        inspect(&mut rt, "local-installing");
        assert!(has_key(&rt, "client-updates-status"));
        assert!(!has_key(&rt, "sidebar-update-confirm"));
        assert!(!rt.elements().iter().any(|el| !el.exiting && el.text.as_deref().is_some_and(|t| t.contains("Couldn’t check"))));
    }
}

#[test]
fn fleet_paired_remote_ordering_verified_recovery_and_sidebar_persistence() {
    #[derive(Default)]
    struct FakeState {
        host_offline_502: bool,
        host_view: serde_json::Value,
        peers: serde_json::Value,
        events: Vec<String>,
        host_posts: usize,
        peer_posts: HashMap<String, usize>,
    }

    let state = Arc::new(Mutex::new(FakeState {
        host_offline_502: false,
        host_view: json!({
            "instanceId": "inst-host",
            "backendVersion": "0.80.0",
            "appVersion": "0.80.0",
            "available": true,
            "staging": true,
            "request": null
        }),
        peers: json!([
            {
                "id": "peer-1",
                "label": "Studio Mac",
                "control": true,
                "version": "0.81.0",
                "status": {
                    "instanceId": "inst-p1",
                    "backendVersion": "0.80.0",
                    "appVersion": "0.80.0",
                    "available": true,
                    "request": null
                }
            },
            {
                "id": "peer-2",
                "label": "Build Box",
                "control": true,
                "version": "0.81.0",
                "status": {
                    "instanceId": "inst-p2",
                    "backendVersion": "0.80.0",
                    "appVersion": "0.80.0",
                    "available": true,
                    "request": null
                }
            },
            {
                "id": "peer-headless",
                "label": "Headless Box",
                "control": true,
                "version": "0.81.0",
                "status": {
                    "instanceId": "inst-p3",
                    "backendVersion": "0.80.0",
                    "appVersion": null,
                    "available": false,
                    "request": null
                }
            },
            {
                "id": "peer-ro",
                "label": "ReadOnly Box",
                "control": false,
                "version": "0.81.0",
                "status": {
                    "instanceId": "inst-p4",
                    "backendVersion": "0.80.0",
                    "appVersion": "0.80.0",
                    "available": true,
                    "request": null
                }
            }
        ]),
        events: Vec::new(),
        host_posts: 0,
        peer_posts: HashMap::new(),
    }));

    let srv = state.clone();
    let (origin, _) = spawn_fleet_http_server(move |req| {
        let mut st = srv.lock().unwrap();
        let inst = ("x-tot-instance".into(), "inst-host".into());
        let ct = ("Content-Type".into(), "application/json".into());

        if st.host_offline_502 {
            return (502, "Bad Gateway", vec![ct], br#"{"error":"502 Bad Gateway"}"#.to_vec());
        }

        if req.method == "POST" && req.path == "/api/host-app-update-stage" {
            let body: serde_json::Value = serde_json::from_str(&req.body).unwrap();
            assert_eq!(body["instanceId"], "inst-host");
            assert_eq!(body["version"], "0.81.0");
            if body["action"] == "prepare" {
                st.events.push("host_prepared".into());
                st.host_view["request"] = json!({
                    "id":"req-host-1", "version":"0.81.0", "phase":"prepared"
                });
            } else {
                assert_eq!(body["action"], "commit");
                assert_eq!(body["requestId"], "req-host-1");
                st.host_posts += 1;
                st.events.push("host_post".into());
                st.host_view["request"]["phase"] = json!("committing");
            }
            return (200, "OK", vec![ct, inst], st.host_view.to_string().into_bytes());
        }
        assert!(!(req.method == "POST" && req.path == "/api/host-app-update"), "a prepared host must not re-download through the legacy install route");
        if req.method == "GET" && req.path == "/api/host-app-update" {
            return (200, "OK", vec![ct, inst], st.host_view.to_string().into_bytes());
        }
        if req.method == "POST" && req.path == "/api/linked-host-updates" {
            let body: serde_json::Value = serde_json::from_str(&req.body).unwrap();
            let id = body["id"].as_str().unwrap().to_owned();
            let inst_id = body["instanceId"].as_str().unwrap().to_owned();
            *st.peer_posts.entry(id.clone()).or_default() += 1;
            st.events.push(format!("peer_post:{id}"));
            let resp = json!({
                "instanceId": inst_id,
                "backendVersion": "0.80.0",
                "appVersion": "0.80.0",
                "available": true,
                "request": { "id": format!("req-{id}"), "version": "0.81.0", "phase": "installing" }
            });
            if let Some(arr) = st.peers.as_array_mut() {
                if let Some(p) = arr.iter_mut().find(|p| p["id"] == id) {
                    p["status"] = resp.clone();
                }
            }
            return (200, "OK", vec![ct, inst], resp.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/linked-host-updates" {
            return (200, "OK", vec![ct, inst], st.peers.to_string().into_bytes());
        }
        (404, "Not Found", vec![ct, inst], b"{}".to_vec())
    });

    let scratch = ScratchDir::new("fleet-paired-order");
    let client = DesktopClient::new(&origin, "inst-host", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(
        client,
        appearance,
        fleet_test_env(scratch.path().join("work"), "0.80.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    let desktop_events = state.clone();
    let desktop_installs = Arc::new(AtomicUsize::new(0));
    let desktop_installs_hook = desktop_installs.clone();
    surfaces.fleet.desktop_install_override = Some(Arc::new(move |staged| {
        assert_eq!(staged.version, "0.81.0");
        desktop_installs_hook.fetch_add(1, Ordering::SeqCst);
        desktop_events.lock().unwrap().events.push("desktop_install".into());
        Ok(())
    }));

    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(serde_json::from_value(state.lock().unwrap().host_view.clone()).unwrap()),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.81.0".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });
    surfaces.fleet.peers = serde_json::from_value(state.lock().unwrap().peers.clone()).unwrap();
    surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "0.81.0");

    surfaces.prepare_fleet(None);
    poll_surfaces_until(&mut surfaces, &mut 0., |s| s.updates_data.as_ref()
        .and_then(|data| data.host_update.as_ref()).and_then(HostUpdateView::preparation)
        .is_some_and(|request| request.phase == "prepared"));
    {
        let st = state.lock().unwrap();
        assert_eq!(st.events, ["host_prepared"]);
        assert_eq!(st.host_posts, 0);
        assert!(st.peer_posts.is_empty());
    }

    // 1. Open the in-place sidebar popover: verify honest skipped reasons & no-controller note.
    assert!(surfaces.sidebar_update_visible());
    surfaces.toggle_sidebar_update_popover();
    let mut rt = sidebar_popover_runtime(surfaces);
    assert!(has_key(&rt, "sidebar-update-popover"));
    assert!(has_key(&rt, "sidebar-update-confirm"));
    assert!(has_key(&rt, "sidebar-update-no-remote-clients-note"));
    assert!(rt.state.surfaces.active().is_none(), "in-place popover must not navigate away");
    let all_text: String = rt
        .elements()
        .into_iter()
        .filter_map(|e| e.text)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(all_text.contains("No remote update controller running"), "must honestly report headless peer: {all_text}");
    assert!(all_text.contains("Read-only link"), "must honestly report read-only peer: {all_text}");
    assert!(all_text.contains("Other paired clients"), "must honestly note clients with no remote controller");
    let studio = all_text.find("Studio Mac\n").expect("first linked computer is visible");
    let build = all_text.find("Build Box\n").expect("second linked computer is visible");
    let host = all_text.find("Hosting computer\n").expect("connected host is visible");
    let desktop = all_text.find("This desktop\n").expect("initiating desktop is visible");
    assert!(host < studio && host < build && build < desktop, "confirmation order: {all_text}");
    assert!(all_text.contains("Restarts first") && all_text.contains("Restarts last"));

    // 2. Confirm fleet update (and click again to verify zero duplicate starts!).
    click_key(&mut rt, "sidebar-update-confirm");
    rt.state.surfaces.confirm_sidebar_fleet_update();

    let mut clock = 10.0;
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| {
        state.lock().unwrap().host_posts == 1 && s.fleet.run.as_ref().is_some_and(|r| {
            r.connected_host.as_ref().is_some_and(|h| h.status.is_in_flight())
        })
    });
    assert_eq!(desktop_installs.load(Ordering::SeqCst), 0, "paired desktop still waits for its host");
    // Simulate host disconnect (502) AND disappearing offers: sidebar must stay visible & actionable!
    state.lock().unwrap().host_offline_502 = true;
    rt.state.surfaces.updates_data = None;
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| {
        s.fleet.host_read_error.is_some()
            && s.sidebar_update_capsule()
                .is_some_and(|c| c.label.contains("Host reconnecting"))
    });
    assert!(rt.state.surfaces.sidebar_update_visible(), "sidebar stays visible when host drops & offers disappear");
    assert!(state.lock().unwrap().peer_posts.is_empty(), "no peer starts during host disconnect");

    // Simulate partial host recovery: backend updated, appVersion still old -> still blocked!
    {
        let mut st = state.lock().unwrap();
        st.host_offline_502 = false;
        st.host_view = json!({
            "instanceId": "inst-host",
            "backendVersion": "0.81.0",
            "appVersion": "0.80.0",
            "available": true,
            "request": { "id": "req-host-1", "version": "0.81.0", "phase": "installing" }
        });
    }
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| {
        s.fleet.host_read_error.is_none()
            && s.updates_data
                .as_ref()
                .and_then(|d| d.host_update.as_ref())
                .is_some_and(|v| v.backend_version == "0.81.0")
    });
    assert!(state.lock().unwrap().peer_posts.is_empty(), "no peer starts during partial host recovery");

    // Both versions match, but phase is still "installing" (not completed) -> still blocked!
    state.lock().unwrap().host_view = json!({
        "instanceId": "inst-host",
        "backendVersion": "0.81.0",
        "appVersion": "0.81.0",
        "available": true,
        "request": { "id": "req-host-1", "version": "0.81.0", "phase": "installing" }
    });
    for _ in 0..3 {
        clock += 2.0;
        rt.state.surfaces.poll(clock);
        thread::sleep(Duration::from_millis(20));
    }
    assert!(state.lock().unwrap().peer_posts.is_empty(), "no peer starts before completed status");


    {
        let mut st = state.lock().unwrap();
        st.events.push("host_verified_completed".into());
        st.host_view["request"]["phase"] = json!("completed");
    }
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |_| {
        let st = state.lock().unwrap();
        st.peer_posts.get("peer-1") == Some(&1) && st.peer_posts.get("peer-2") == Some(&1)
    });
    assert_eq!(state.lock().unwrap().host_posts, 1, "the connected host restarted first");
    assert_eq!(state.lock().unwrap().peer_posts.len(), 2, "only controllable available peers dispatched");

    // 7. Peer-1 disconnects briefly while restarting; Peer-2 completes -> desktop STILL waits!
    state.lock().unwrap().peers = json!([
        {
            "id": "peer-1",
            "label": "Studio Mac",
            "control": true,
            "version": null,
            "error": "Couldn’t check this computer. Check its connection and try again."
        },
        {
            "id": "peer-2",
            "label": "Build Box",
            "control": true,
            "version": null,
            "status": {
                "instanceId": "inst-p2",
                "backendVersion": "0.81.0",
                "appVersion": "0.81.0",
                "available": true,
                "request": { "id": "req-peer-2", "version": "0.81.0", "phase": "completed" }
            }
        }
    ]);
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| {
        s.fleet.run.as_ref().is_some_and(|r| {
            r.peers.iter().any(|p| p.target.peer.as_deref() == Some("peer-2") && p.status.is_done())
        })
    });
    assert_eq!(desktop_installs.load(Ordering::SeqCst), 0, "paired desktop waits while peer-1 reconnects");
    assert!(rt.state.surfaces.sidebar_update_visible(), "sidebar stays visible while peer-1 reconnects");

    // 8. Peer-1 recovers -> paired desktop installs & restarts LAST!
    {
        let mut st = state.lock().unwrap();
        st.events.push("peers_verified_completed".into());
        st.peers = json!([
            {
                "id": "peer-1",
                "label": "Studio Mac",
                "control": true,
                "version": null,
                "status": {
                    "instanceId": "inst-p1",
                    "backendVersion": "0.81.0",
                    "appVersion": "0.81.0",
                    "available": true,
                    "request": { "id": "req-peer-1", "version": "0.81.0", "phase": "completed" }
                }
            },
            {
                "id": "peer-2",
                "label": "Build Box",
                "control": true,
                "version": null,
                "status": {
                    "instanceId": "inst-p2",
                    "backendVersion": "0.81.0",
                    "appVersion": "0.81.0",
                    "available": true,
                    "request": { "id": "req-peer-2", "version": "0.81.0", "phase": "completed" }
                }
            }
        ]);
    }
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| s.pending_quit);

    assert_eq!(desktop_installs.load(Ordering::SeqCst), 1, "paired desktop restarted exactly once");
    assert_eq!(state.lock().unwrap().host_posts, 1, "no duplicate host starts");
    assert_eq!(state.lock().unwrap().peer_posts.get("peer-1"), Some(&1), "no duplicate peer-1 starts");
    assert_eq!(state.lock().unwrap().peer_posts.get("peer-2"), Some(&1), "no duplicate peer-2 starts");

    let events = state.lock().unwrap().events.clone();
    let pos_host = events.iter().position(|e| e == "host_post").unwrap();
    let pos_host_ok = events.iter().position(|e| e == "host_verified_completed").unwrap();
    let pos_p1 = events.iter().position(|e| e == "peer_post:peer-1").unwrap();
    let pos_p2 = events.iter().position(|e| e == "peer_post:peer-2").unwrap();
    let pos_peers_ok = events.iter().position(|e| e == "peers_verified_completed").unwrap();
    let pos_desktop = events.iter().position(|e| e == "desktop_install").unwrap();
    assert!(pos_host < pos_host_ok && pos_host_ok < pos_p1 && pos_host_ok < pos_p2);
    assert!(pos_p1 < pos_peers_ok && pos_p2 < pos_peers_ok && pos_peers_ok < pos_desktop);
    assert!(scratch.path().join("work/fleet-update-run.json").is_file());
}

#[test]
fn fleet_ambiguous_disconnect_no_duplicate_start_and_instance_change_fails_host() {
    // Part A: POST /api/host-app-update drops with 502, but the host actually queued the request.
    // Must probe via GET and recover WITHOUT sending a duplicate POST!
    let host_posts = Arc::new(AtomicUsize::new(0));
    let peer_posts = Arc::new(AtomicUsize::new(0));
    let host_phase = Arc::new(Mutex::new("queued".to_owned()));
    let host_instance = Arc::new(Mutex::new("inst-a".to_owned()));

    let hp = host_posts.clone();
    let pp = peer_posts.clone();
    let hph = host_phase.clone();
    let hinst = host_instance.clone();
    let (origin, _) = spawn_fleet_http_server(move |req| {
        let ct = ("Content-Type".into(), "application/json".into());
        let inst = ("x-tot-instance".into(), "inst-a".into());
        if req.method == "POST" && req.path == "/api/host-app-update" {
            hp.fetch_add(1, Ordering::SeqCst);
            return (502, "Bad Gateway", vec![ct], br#"{"error":"502 Bad Gateway"}"#.to_vec());
        }
        if req.method == "GET" && req.path == "/api/host-app-update" {
            let phase = hph.lock().unwrap().clone();
            let id = hinst.lock().unwrap().clone();
            let (bver, aver) = if phase == "completed" {
                ("0.81.0", "0.81.0")
            } else {
                ("0.80.0", "0.80.0")
            };
            let body = json!({
                "instanceId": id,
                "backendVersion": bver,
                "appVersion": aver,
                "available": true,
                "request": { "id": "req-1", "version": "0.81.0", "phase": phase }
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "POST" && req.path == "/api/linked-host-updates" {
            pp.fetch_add(1, Ordering::SeqCst);
            let body = json!({
                "instanceId": "inst-p1",
                "backendVersion": "0.81.0",
                "appVersion": "0.81.0",
                "available": true,
                "request": { "id": "req-p1", "version": "0.81.0", "phase": "completed" }
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/linked-host-updates" {
            return (200, "OK", vec![ct, inst], b"[]".to_vec());
        }
        (404, "Not Found", vec![ct, inst], b"{}".to_vec())
    });

    let scratch = ScratchDir::new("fleet-ambiguous");
    let client = DesktopClient::new(&origin, "inst-a", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(
        client,
        appearance,
        fleet_test_env(scratch.path().join("work"), "0.81.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(HostUpdateView {
            instance_id: "inst-a".into(),
            host_name: None,
            backend_version: "0.80.0".into(),
            app_version: Some("0.80.0".into()),
            available: true,
            request: None,
            ..HostUpdateView::default()
        }),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.81.0".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });
    surfaces.fleet.peers = vec![super::fleet::Peer {
        id: "p1".into(),
        label: "Peer 1".into(),
        control: true,
        status: Some(HostUpdateView {
            instance_id: "inst-p1".into(),
            host_name: None,
            backend_version: "0.80.0".into(),
            app_version: Some("0.80.0".into()),
            available: true,
            request: None,
            ..HostUpdateView::default()
        }),
        version: Some("0.81.0".into()),
        error: None,
    }];

    surfaces.confirm_sidebar_fleet_update();
    let mut clock = 5.0;
    // After 502 on POST, GET sees "queued" -> ambiguous start resolved without duplicate POST!
    poll_surfaces_until(&mut surfaces, &mut clock, |s| {
        host_posts.load(Ordering::SeqCst) == 1
            && s.fleet.run.as_ref().is_some_and(|r| {
                matches!(
                    r.connected_host.as_ref().map(|h| &h.status),
                    Some(super::fleet::StepStatus::Running { ambiguous_start: false, .. })
                )
            })
    });
    assert_eq!(host_posts.load(Ordering::SeqCst), 1, "must NOT re-POST on ambiguous 502");
    assert_eq!(peer_posts.load(Ordering::SeqCst), 0, "wait for host recovery");

    // Part B: Now simulate host returning a DIFFERENT instanceId -> fails immediately without repeating either request.
    *host_instance.lock().unwrap() = "inst-CHANGED".into();
    *host_phase.lock().unwrap() = "completed".into();
    poll_surfaces_until(&mut surfaces, &mut clock, |s| {
        s.fleet.run.as_ref().is_some_and(|r| r.connected_host_blocked())
    });
    assert_eq!(peer_posts.load(Ordering::SeqCst), 0, "instance change must block peers");
    assert_eq!(host_posts.load(Ordering::SeqCst), 1);
    let cap = surfaces.sidebar_update_capsule().unwrap();
    assert_eq!(cap.tone, super::fleet::SidebarUpdateTone::Error);
    assert_eq!(cap.action, Some(super::fleet::SidebarCapsuleAction::Retry));
    assert!(surfaces.sidebar_update_visible());
}

#[test]
fn fleet_locally_hosted_durable_coordination_recovery_and_rollback() {
    let host_posts = Arc::new(AtomicUsize::new(0));
    let peer_posts = Arc::new(AtomicUsize::new(0));
    let host_view = Arc::new(Mutex::new(json!({
        "instanceId": "inst-local",
        "backendVersion": "0.80.0",
        "appVersion": "0.80.0",
        "available": true,
        "request": null
    })));
    let peer_done = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let hp = host_posts.clone();
    let pp = peer_posts.clone();
    let hv = host_view.clone();
    let pd = peer_done.clone();
    let (origin, _) = spawn_fleet_http_server(move |req| {
        let ct = ("Content-Type".into(), "application/json".into());
        let inst = ("x-tot-instance".into(), "inst-local".into());
        if req.method == "POST" && req.path == "/api/host-app-update" {
            hp.fetch_add(1, Ordering::SeqCst);
            return (200, "OK", vec![ct, inst], hv.lock().unwrap().to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/host-app-update" {
            return (200, "OK", vec![ct, inst], hv.lock().unwrap().to_string().into_bytes());
        }
        if req.method == "POST" && req.path == "/api/linked-host-updates" {
            pp.fetch_add(1, Ordering::SeqCst);
            let resp = json!({
                "instanceId": "inst-rem",
                "backendVersion": "0.80.0",
                "appVersion": "0.80.0",
                "available": true,
                "request": { "id": "req-rem", "version": "0.81.0", "phase": "installing" }
            });
            return (200, "OK", vec![ct, inst], resp.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/linked-host-updates" {
            let done = pd.load(Ordering::SeqCst);
            let status = if done {
                json!({
                    "instanceId": "inst-rem",
                    "backendVersion": "0.81.0",
                    "appVersion": "0.81.0",
                    "available": true,
                    "request": { "id": "req-rem", "version": "0.81.0", "phase": "completed" }
                })
            } else {
                json!({
                    "instanceId": "inst-rem",
                    "backendVersion": "0.80.0",
                    "appVersion": "0.80.0",
                    "available": true,
                    "request": { "id": "req-rem", "version": "0.81.0", "phase": "installing" }
                })
            };
            let body = json!([{
                "id": "peer-rem",
                "label": "Remote Host",
                "control": true,
                "version": if done { json!(null) } else { json!("0.81.0") },
                "status": status
            }]);
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        (404, "Not Found", vec![ct, inst], b"{}".to_vec())
    });

    // Step 1: Locally-hosted app initiates fleet update -> uses install_local, NEVER races POST /api/host-app-update or peers!
    let scratch = ScratchDir::new("fleet-local-coord");
    let work_dir = scratch.path().join("work");
    let client = DesktopClient::new(&origin, "inst-local", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(
        client.clone(),
        appearance,
        fleet_test_env(work_dir.clone(), "0.80.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(true);
    let local_installs = Arc::new(AtomicUsize::new(0));
    let li = local_installs.clone();
    surfaces.fleet.local_install_override = Some(Arc::new(move |staged| {
        assert_eq!(staged.version, "0.81.0");
        li.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }));
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(serde_json::from_value(host_view.lock().unwrap().clone()).unwrap()),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.81.0".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });
    surfaces.fleet.peers = vec![super::fleet::Peer {
        id: "peer-rem".into(),
        label: "Remote Host".into(),
        control: true,
        status: Some(HostUpdateView {
            instance_id: "inst-rem".into(),
            host_name: None,
            backend_version: "0.80.0".into(),
            app_version: Some("0.80.0".into()),
            available: true,
            request: None,
            ..HostUpdateView::default()
        }),
        version: Some("0.81.0".into()),
        error: None,
    }];
    surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "0.81.0");

    surfaces.confirm_sidebar_fleet_update();
    let mut clock = 1.0;
    poll_surfaces_until(&mut surfaces, &mut clock, |s| s.pending_quit);

    assert_eq!(local_installs.load(Ordering::SeqCst), 1, "local coordinated install ran once");
    assert_eq!(host_posts.load(Ordering::SeqCst), 0, "must NOT race install_local with POST /api/host-app-update");
    assert_eq!(peer_posts.load(Ordering::SeqCst), 0, "wait for local restart");
    let saved_file = work_dir.join("fleet-update-run.json");
    assert!(saved_file.is_file(), "durable fleet run must be saved before local restart");

    // Step 2A: Verify rollback path (isolated copy of work_dir): fails cleanly, NEVER dispatches peers!
    let rollback_dir = scratch.path().join("work-rollback");
    fs::create_dir_all(&rollback_dir).unwrap();
    fs::copy(&saved_file, rollback_dir.join("fleet-update-run.json")).unwrap();
    fs::write(
        rollback_dir.join("last-update.txt"),
        "failed Relaunch failed; the previous version was restored.",
    )
    .unwrap();
    let mut rolled_back = DesktopSurfacesState::with_stores(
        client.clone(),
        AppearanceStore::new(Some(scratch.path().join("appearance-rb.json"))),
        fleet_test_env(rollback_dir, "0.80.0"),
    );
    rolled_back.fleet.coordinates_local_host_override = Some(true);
    let mut rb_clock = 1.0;
    for _ in 0..3 {
        rb_clock += 2.0;
        rolled_back.poll(rb_clock);
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(peer_posts.load(Ordering::SeqCst), 0, "rollback must block peers");
    assert!(rolled_back.sidebar_update_visible(), "sidebar shows rollback error without offers");
    assert_eq!(
        rolled_back.sidebar_update_capsule().unwrap().tone,
        super::fleet::SidebarUpdateTone::Error
    );

    // Step 2B: Verify the local restart before dispatching the peer.
    fs::write(work_dir.join("last-update.txt"), "ok 0.81.0").unwrap();
    *host_view.lock().unwrap() = json!({
        "instanceId": "inst-local",
        "backendVersion": "0.80.0",
        "appVersion": "0.81.0",
        "available": true,
        "request": { "id": "req-local", "version": "0.81.0", "phase": "installing" }
    });
    let mut resumed = DesktopSurfacesState::with_stores(
        client,
        AppearanceStore::new(Some(scratch.path().join("appearance-ok.json"))),
        fleet_test_env(work_dir.clone(), "0.81.0"),
    );
    resumed.fleet.coordinates_local_host_override = Some(true);
    assert!(resumed.sidebar_update_visible(), "sidebar stays visible after relaunch while resuming fleet");
    let mut ok_clock = 1.0;
    for _ in 0..3 {
        ok_clock += 2.0;
        resumed.poll(ok_clock);
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(peer_posts.load(Ordering::SeqCst), 0, "wait for local host recovery");

    // Verify actual local host recovery before reporting the fleet complete.
    *host_view.lock().unwrap() = json!({
        "instanceId": "inst-local",
        "backendVersion": "0.81.0",
        "appVersion": "0.81.0",
        "available": true,
        "request": { "id": "req-local", "version": "0.81.0", "phase": "completed" }
    });
    assert_eq!(host_posts.load(Ordering::SeqCst), 0, "never POST /api/host-app-update for local coordinated host");

    poll_surfaces_until(&mut resumed, &mut ok_clock, |_| peer_posts.load(Ordering::SeqCst) == 1);
    peer_done.store(true, Ordering::SeqCst);
    poll_surfaces_until(&mut resumed, &mut ok_clock, |s| {
        s.fleet.run.as_ref().is_some_and(|r| r.all_done())
    });
    assert!(!saved_file.exists(), "durable fleet file cleaned up after completion");
    assert_eq!(peer_posts.load(Ordering::SeqCst), 1, "remote peer started exactly once");
}

#[test]
fn fleet_peer_failure_pauses_paired_desktop_and_retries_without_duplicate_starts() {
    let host_posts = Arc::new(AtomicUsize::new(0));
    let p1_posts = Arc::new(AtomicUsize::new(0));
    let p2_posts = Arc::new(AtomicUsize::new(0));
    let p2_should_fail = Arc::new(std::sync::atomic::AtomicBool::new(true));

    let hp = host_posts.clone();
    let p1p = p1_posts.clone();
    let p2p = p2_posts.clone();
    let p2f = p2_should_fail.clone();
    let (origin, _) = spawn_fleet_http_server(move |req| {
        let ct = ("Content-Type".into(), "application/json".into());
        let inst = ("x-tot-instance".into(), "inst-host".into());
        if req.method == "POST" && req.path == "/api/host-app-update" {
            hp.fetch_add(1, Ordering::SeqCst);
            let body = json!({
                "instanceId": "inst-host",
                "backendVersion": "0.81.0",
                "appVersion": "0.81.0",
                "available": true,
                "request": { "id": "req-h", "version": "0.81.0", "phase": "completed" }
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/host-app-update" {
            let body = json!({
                "instanceId": "inst-host",
                "backendVersion": "0.81.0",
                "appVersion": "0.81.0",
                "available": true,
                "request": { "id": "req-h", "version": "0.81.0", "phase": "completed" }
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "POST" && req.path == "/api/linked-host-updates" {
            let body: serde_json::Value = serde_json::from_str(&req.body).unwrap();
            let id = body["id"].as_str().unwrap();
            if id == "peer-1" {
                p1p.fetch_add(1, Ordering::SeqCst);
                let resp = json!({
                    "instanceId": "inst-p1",
                    "backendVersion": "0.81.0",
                    "appVersion": "0.81.0",
                    "available": true,
                    "request": { "id": "req-p1", "version": "0.81.0", "phase": "completed" }
                });
                return (200, "OK", vec![ct, inst], resp.to_string().into_bytes());
            }
            p2p.fetch_add(1, Ordering::SeqCst);
            let resp = if p2f.load(Ordering::SeqCst) {
                json!({
                    "instanceId": "inst-p2",
                    "backendVersion": "0.80.0",
                    "appVersion": "0.80.0",
                    "available": true,
                    "request": { "id": "req-p2", "version": "0.81.0", "phase": "error", "error": "Disk full on Peer 2." }
                })
            } else {
                json!({
                    "instanceId": "inst-p2",
                    "backendVersion": "0.81.0",
                    "appVersion": "0.81.0",
                    "available": true,
                    "request": { "id": "req-p2-retry", "version": "0.81.0", "phase": "completed" }
                })
            };
            return (200, "OK", vec![ct, inst], resp.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/linked-host-updates" {
            let fail = p2f.load(Ordering::SeqCst);
            let body = json!([
                {
                    "id": "peer-1",
                    "label": "Peer 1",
                    "control": true,
                    "version": null,
                    "status": {
                        "instanceId": "inst-p1",
                        "backendVersion": "0.81.0",
                        "appVersion": "0.81.0",
                        "available": true,
                        "request": { "id": "req-p1", "version": "0.81.0", "phase": "completed" }
                    }
                },
                {
                    "id": "peer-2",
                    "label": "Peer 2",
                    "control": true,
                    "version": if fail { json!("0.81.0") } else { json!(null) },
                    "status": if fail {
                        json!({
                            "instanceId": "inst-p2",
                            "backendVersion": "0.80.0",
                            "appVersion": "0.80.0",
                            "available": true,
                            "request": { "id": "req-p2", "version": "0.81.0", "phase": "error", "error": "Disk full on Peer 2." }
                        })
                    } else {
                        json!({
                            "instanceId": "inst-p2",
                            "backendVersion": "0.81.0",
                            "appVersion": "0.81.0",
                            "available": true,
                            "request": { "id": "req-p2-retry", "version": "0.81.0", "phase": "completed" }
                        })
                    }
                }
            ]);
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        (404, "Not Found", vec![ct, inst], b"{}".to_vec())
    });

    let scratch = ScratchDir::new("fleet-peer-retry");
    let client = DesktopClient::new(&origin, "inst-host", "", None, None).unwrap();
    let appearance = AppearanceStore::new(Some(scratch.path().join("appearance.json")));
    let mut surfaces = DesktopSurfacesState::with_stores(
        client,
        appearance,
        fleet_test_env(scratch.path().join("work"), "0.80.0"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    let desktop_installs = Arc::new(AtomicUsize::new(0));
    let di = desktop_installs.clone();
    surfaces.fleet.desktop_install_override = Some(Arc::new(move |_| {
        di.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }));
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(HostUpdateView {
            instance_id: "inst-host".into(),
            host_name: None,
            backend_version: "0.80.0".into(),
            app_version: Some("0.80.0".into()),
            available: true,
            request: None,
            ..HostUpdateView::default()
        }),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.81.0".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });
    surfaces.fleet.peers = vec![
        super::fleet::Peer {
            id: "peer-1".into(),
            label: "Peer 1".into(),
            control: true,
            status: Some(HostUpdateView {
                instance_id: "inst-p1".into(),
                host_name: None,
                backend_version: "0.80.0".into(),
                app_version: Some("0.80.0".into()),
                available: true,
                request: None,
                ..HostUpdateView::default()
            }),
            version: Some("0.81.0".into()),
            error: None,
        },
        super::fleet::Peer {
            id: "peer-2".into(),
            label: "Peer 2".into(),
            control: true,
            status: Some(HostUpdateView {
                instance_id: "inst-p2".into(),
                host_name: None,
                backend_version: "0.80.0".into(),
                app_version: Some("0.80.0".into()),
                available: true,
                request: None,
                ..HostUpdateView::default()
            }),
            version: Some("0.81.0".into()),
            error: None,
        },
    ];
    surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "0.81.0");
    surfaces.toggle_sidebar_update_popover();

    let mut rt = sidebar_popover_runtime(surfaces);
    click_key(&mut rt, "sidebar-update-confirm");

    let mut clock = 1.0;
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| {
        s.fleet.run.as_ref().is_some_and(|r| r.peers_have_failure() && !r.is_active())
    });
    rt.update(|_, _| {});
    rt.frame(1. / 60.);

    // Desktop must NOT auto-restart while Peer 2 failed; popover offers Retry and Dismiss.
    assert_eq!(desktop_installs.load(Ordering::SeqCst), 0);
    assert!(!rt.state.surfaces.pending_quit);
    assert!(has_key(&rt, "sidebar-update-retry"));
    assert!(!has_key(&rt, "sidebar-update-restart-desktop"));
    assert!(has_key(&rt, "sidebar-update-dismiss"));
    let cap = rt.state.surfaces.sidebar_update_capsule().unwrap();
    assert_eq!(cap.tone, super::fleet::SidebarUpdateTone::Error);
    assert!(cap.label.contains("Peer 2 failed"), "got: {}", cap.label);

    // Retry only Peer 2, then install this desktop.
    p2_should_fail.store(false, Ordering::SeqCst);
    click_key(&mut rt, "sidebar-update-retry");
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| s.pending_quit);

    assert_eq!(host_posts.load(Ordering::SeqCst), 1, "the connected host starts only once across the peer retry");
    assert_eq!(p1_posts.load(Ordering::SeqCst), 1, "peer-1 was already done; zero duplicate starts");
    assert_eq!(p2_posts.load(Ordering::SeqCst), 2, "only failed peer-2 was retried");
    assert_eq!(desktop_installs.load(Ordering::SeqCst), 1, "paired desktop restarted last after retry succeeded");
}

#[test]
fn fleet_workspace_sidebar_button_offers_in_place_and_persists_status_on_drop() {
    let fail_host = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let fh = fail_host.clone();
    let (origin, _) = spawn_fleet_http_server(move |req| {
        let ct = ("Content-Type".into(), "application/json".into());
        let inst = ("x-tot-instance".into(), "inst-ws".into());
        if fh.load(Ordering::SeqCst) {
            return (502, "Bad Gateway", vec![ct], br#"{"error":"502 Bad Gateway"}"#.to_vec());
        }
        if req.method == "POST" && req.path == "/api/host-app-update" {
            let body = json!({
                "instanceId": "inst-ws",
                "backendVersion": "0.80.0",
                "appVersion": "0.80.0",
                "available": true,
                "request": { "id": "req-ws", "version": "0.81.0", "phase": "error", "error": "Host disk full." }
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/host-app-update" {
            let body = json!({
                "instanceId": "inst-ws",
                "backendVersion": "0.80.0",
                "appVersion": "0.80.0",
                "available": true,
                "request": null
            });
            return (200, "OK", vec![ct, inst], body.to_string().into_bytes());
        }
        if req.method == "GET" && req.path == "/api/linked-host-updates" {
            return (200, "OK", vec![ct, inst], b"[]".to_vec());
        }
        (404, "Not Found", vec![ct, inst], b"{}".to_vec())
    });

    let scratch = ScratchDir::new("fleet-ws-sidebar");
    let mut st = crate::tests::state(&origin, false);
    st.surfaces.client_update_env = fleet_test_env(scratch.path().join("work"), "0.80.0");
    st.surfaces.fleet.coordinates_local_host_override = Some(false);
    st.surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(HostUpdateView {
            instance_id: "inst-ws".into(),
            host_name: None,
            backend_version: "0.80.0".into(),
            app_version: Some("0.80.0".into()),
            available: true,
            request: None,
            ..HostUpdateView::default()
        }),
        release_check: Some(Ok(DesktopReleaseCheck {
            available: true,
            version: Some("0.81.0".into()),
            release_url: None,
            notes: None,
            ..Default::default()
        })),
    });

    let mut rt = Runtime::new(st, crate::workspace_view::view, (1180., 760.), Env::new(true, 1.));
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
    let click = |rt: &mut Runtime<crate::State>, key: &str| {
        let elem = rt
            .elements()
            .into_iter()
            .find(|el| el.key.as_deref() == Some(key))
            .unwrap_or_else(|| panic!("missing workspace element {key}"));
        let [x, y, w, h] = elem.rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
    };
    let has = |rt: &Runtime<crate::State>, key: &str| {
        rt.elements()
            .into_iter()
            .any(|el| !el.exiting && el.key.as_deref() == Some(key))
    };

    assert!(has(&rt, "sidebar-update"), "update button shown in sidebar footer");
    assert!(!has(&rt, "sidebar-update-popover"));
    assert!(rt.state.surfaces.active().is_none());

    // A host-only offer exposes the same action before and after pinning.
    let [x, y, w, h] = crate::tests::find(&rt, "sidebar-update").unwrap();
    rt.pointer_move(x + w / 2., y + h / 2.);
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(!rt.state.surfaces.sidebar_update_open());
    assert!(has(&rt, "sidebar-update-popover"));
    assert!(has(&rt, "sidebar-update-confirm"));
    click(&mut rt, "sidebar-update");
    for _ in 0..5 {
        rt.frame(1. / 60.);
    }
    assert!(has(&rt, "sidebar-update-popover"), "in-place popover opened");
    assert!(has(&rt, "sidebar-update-confirm"), "clear restart confirm button shown");
    assert!(rt.state.surfaces.active().is_none(), "stayed in conversation (did not jump to Settings)");

    // Confirm -> host returns error -> sidebar capsule appears & stays visible even when offers disappear & host drops!
    click(&mut rt, "sidebar-update-confirm");
    let mut clock = 1.0;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        clock += 2.0;
        rt.update(|s, _| {
            s.surfaces.poll(clock);
        });
        rt.frame(1. / 60.);
        if rt.state.surfaces.fleet.run.as_ref().is_some_and(|r| r.has_failures()) {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    // Close popover, drop connection and clear offers: sidebar status capsule MUST stay visible and actionable!
    fail_host.store(true, Ordering::SeqCst);
    rt.update(|s, _| {
        s.surfaces.close_sidebar_update_popover();
        s.surfaces.updates_data = None;
    });
    for _ in 0..5 {
        rt.frame(1. / 60.);
    }
    assert!(!has(&rt, "sidebar-update-popover"));
    assert!(has(&rt, "sidebar-update"), "sidebar update button persists after offers disappear");
    assert!(!has(&rt, "sidebar-update-status"), "compact sidebar button replaces the large status capsule");
    assert_eq!(rt.state.surfaces.sidebar_update_visual(), super::fleet::SidebarUpdateVisual::Error);
    // Re-opening the compact button reveals the actionable error popover with retry!
    click(&mut rt, "sidebar-update");
    for _ in 0..5 {
        rt.frame(1. / 60.);
    }
    assert!(has(&rt, "sidebar-update-popover"), "clicking compact error icon opens popover");
    assert!(has(&rt, "sidebar-update-retry"), "retry action is available inside popover");
}

#[test]
fn installed_update_labels_use_embedded_build_identity_with_optional_date() {
    let scratch = ScratchDir::new("build-label");
    let env = fleet_test_env(scratch.path().into(), "1.12.0");
    let mut build = snapshot_updates::InstalledBuild {
        channel: "release".into(), source_commit: "a".repeat(40), ..Default::default()
    };
    assert_eq!(env.installed_build_label_for(&build), "v1.12.0 · Stable");

    build.channel = "snapshot".into();
    build.sequence = Some(72);
    assert_eq!(env.installed_build_label_for(&build), "v1.12.0-latest.72.aaaaaaa");
    assert_eq!(env.installed_build_date_label_for(&build), None);
    fs::write(env.channel_state_dir().join(format!("snapshot-label-{}", build.source_commit)),
        r#"{"stable_version":"1.11.4","issued_at":1796409000}"#).unwrap();
    assert_eq!(env.installed_build_label_for(&build), "v1.12.0-latest.20261204.183000");
    let date = env.installed_build_date_label_for(&build).unwrap();
    assert!(date.contains("Dec 4"));
    assert!(date.ends_with("6:30 PM UTC"));
    build.source_commit = "b".repeat(40);
    assert_eq!(env.installed_build_label_for(&build), "v1.12.0-latest.72.bbbbbbb");
    assert_eq!(env.installed_build_date_label_for(&build), None);
}

#[test]
fn installed_latest_preview_names_its_intended_release_without_relabeling_stable() {
    let scratch = ScratchDir::new("latest-preview-label");
    let env = fleet_test_env(scratch.path().into(), "2.30.2");
    let mut build: snapshot_updates::InstalledBuild = serde_json::from_value(json!({
        "channel": "snapshot", "sourceCommit": "a".repeat(40), "sequence": 2123, "sourceDirty": false,
        "latestPreview": {"nextStable":"2.30.3", "builtAt":1796409000}
    })).unwrap();
    assert_eq!(env.installed_build_label_for(&build), "v2.30.3-latest.20261204.183000");
    assert_eq!(env.app_version, "2.30.2");
    build.channel = "release".into();
    assert_eq!(env.installed_build_label_for(&build), "v2.30.2 · Stable");
}

#[test]
fn stable_return_offers_current_published_release_even_if_older_but_not_an_alpha() {
    let from_feed = |version: &str| serde_json::from_value(json!({
        "available": false,
        "version": version,
        "releaseUrl": format!("https://github.com/hapwi/tot/releases/tag/v{version}"),
    })).unwrap();
    assert!(select_stable_offer(from_feed("1.11.4"), "1.11.5", false).unwrap().is_none());
    for installed in ["1.11.4", "1.11.5"] {
        let offer = select_stable_offer(from_feed("1.11.4"), installed, true).unwrap().unwrap();
        assert_eq!(offer.display_version(), "1.11.4 · Stable");
    }
    assert!(select_stable_offer(from_feed("1.11.5-alpha.1"), "1.11.5", true).is_err());
}

#[test]
fn stable_return_requires_exact_or_verified_forward_host_source() {
    let build = snapshot_updates::InstalledBuild {
        channel: "snapshot".into(), source_commit: valid_commit(), sequence: Some(512),
        ..Default::default()
    };
    let manifest = |version: &str, commit: &str, sequence: Option<u64>| {
        let mut value: serde_json::Value = serde_json::from_str(
            &sample_manifest_json(version, "linux", "x64", "unused.zip", &"a".repeat(64), &"b".repeat(64), ""),
        ).unwrap();
        value["sourceCommit"] = json!(commit);
        value["sequence"] = json!(sequence);
        serde_json::from_value::<ReleaseManifest>(value).unwrap()
    };
    let other = "b".repeat(40);
    let installed = "1.11.4";
    assert_eq!(check_stable_host_source(&build, installed, &manifest(installed, &build.source_commit, None)), Ok(()));
    assert_eq!(check_stable_host_source(&build, installed, &manifest("1.11.5", &other, Some(513))), Ok(()));
    for rejected in [
        manifest("1.11.3", &other, Some(511)),
        manifest(installed, &other, Some(512)),
        manifest("1.11.5", &other, None),
        manifest("1.11.5", &other, Some(511)),
    ] {
        let reason = check_stable_host_source(&build, installed, &rejected).unwrap_err();
        assert!(reason.contains("not verified to support this host’s saved data"));
        assert!(reason.contains("back up this host"));
    }
}

#[test]
fn stable_return_shipped_mac_identity_is_accepted_for_both_channels() {
    let version = "1.11.4";
    let names = asset_names(version, TargetPlatform::DarwinArm64).unwrap();
    let digest = "a".repeat(64);
    let signing = "Developer ID Application: Fixture Name (FIXTURE123)";
    let mut raw: serde_json::Value = serde_json::from_str(&sample_manifest_json(
        version, "darwin", "arm64", &names.archive, &digest, &"b".repeat(64), signing,
    )).unwrap();
    raw["notarization"] = json!("Notarized and stapled");
    let installed = MacSigningIdentity { authority: signing.into(), team_id: "FIXTURE123".into() };
    let manifest: ReleaseManifest = serde_json::from_value(raw.clone()).unwrap();
    verify_manifest(&manifest, version, TargetPlatform::DarwinArm64, &names, &digest, true).unwrap();
    verify_mac_release_provenance(&manifest, &installed).unwrap();
    let stage = ScratchDir::new("stable-release-identity");
    let target = StableReturn { scope: StableSwitchScope::PairedDesktop, source_commit: valid_commit() };
    let identity = stage.path().join("tot-release.json");
    let mut packaged = json!({ "channel": "release", "sourceCommit": valid_commit(),
        "version": version, "sourceTag": "v1.11.4" });
    fs::write(&identity, packaged.to_string()).unwrap();
    verify_stable_return_payload(stage.path(), &manifest, &target).unwrap();
    packaged["sourceCommit"] = json!("b".repeat(40));
    fs::write(&identity, packaged.to_string()).unwrap();
    assert!(verify_stable_return_payload(stage.path(), &manifest, &target).is_err());

    let snapshot: snapshot_updates::Snapshot = serde_json::from_value(json!({
        "schemaVersion": 1, "channel": "snapshot", "sourceRepository": "hapwi/tot",
        "sourceBranch": "main", "sourceCommit": valid_commit(), "version": version,
        "sequence": 300, "target": "darwin-arm64", "issuedAt": 1, "expiresAt": 2,
        "assets": {
            "manifest": {"name": names.manifest, "size": 1, "sha256": digest},
            "archive": {"name": names.archive, "size": 1, "sha256": digest}
        }
    })).unwrap();
    raw["channel"] = json!("snapshot");
    raw["sourceBranch"] = json!("main");
    raw["sequence"] = json!(300);
    raw.as_object_mut().unwrap().remove("sourceTag");
    let verify_snapshot = |raw| {
        let candidate = serde_json::from_value(raw).unwrap();
        verify_package_manifest(&candidate, version, TargetPlatform::DarwinArm64, &names, &digest, true, Some(&snapshot))
    };
    assert_eq!(verify_snapshot(raw.clone()), Ok(()));
    raw["bundleId"] = json!("com.hapwi.tot.rune");
    assert!(verify_snapshot(raw).unwrap_err().contains("bundle identifier"));
}

#[test]
fn fleet_latest_settings_review_includes_same_version_host_and_linked_snapshot() {
    let scratch = ScratchDir::new("latest-fleet-review");
    let mut surfaces = DesktopSurfacesState::with_stores(
        DesktopClient::new("http://127.0.0.1:1", "host", "", None, None).unwrap(),
        AppearanceStore::new(None), fleet_test_env(scratch.path().join("work"), "2.30.2"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    let view = |instance: &str, sequence: u64| -> HostUpdateView {
        serde_json::from_value(json!({
            "instanceId": instance, "backendVersion": "2.30.2", "appVersion": "2.30.2",
            "channel": "latest", "installedChannel": "latest", "available": true,
            "latestChecked": true, "staging": true, "sequence": 2100,
            "latestOffer": {"version": "2.30.2", "sourceCommit": "a".repeat(40), "sequence": sequence}
        })).unwrap()
    };
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(view("host", 2111)), ..Default::default()
    });
    surfaces.fleet.peers = vec![super::fleet::Peer {
        id: "peer".into(), label: "Linked computer".into(), control: true,
        status: Some(view("peer", 2112)), version: None, error: None,
    }];
    let mut rt = Runtime::new(HarnessState { surfaces }, |s: &HarnessState, cx| {
        super::settings_system::settings_updates_body(
            &s.surfaces, |state: &mut HarnessState| &mut state.surfaces,
            &s.surfaces.colors(cx.system_dark()), rune::col().w_full().gap(8.),
        )
    }, (920., 900.), Env::new(false, 1.));
    rt.frame(1. / 60.);
    assert!(has_key(&rt, "updates-prepare-all"));
    click_key(&mut rt, "updates-all");
    let plan = rt.state.surfaces.fleet.confirm.as_ref().unwrap();
    assert_eq!(plan.count(), 2);
    assert_eq!(plan.hosts[0].snapshot.as_ref().unwrap().sequence, 2111);
    assert_eq!(plan.hosts[1].snapshot.as_ref().unwrap().sequence, 2112);
}

#[test]
fn host_update_button_prepares_then_commits_and_verifies_latest_without_a_dialog() {
    let scratch = ScratchDir::new("host-update-button");
    let view = |phase: &str| {
        let done = phase == "completed";
        let mut data = json!({
            "instanceId":"studio", "backendVersion":"2.30.2", "appVersion":"2.30.2",
            "channel":"latest", "installedChannel":"latest", "available":true, "staging":true,
            "latestChecked": !done, "sequence": if done { 2111 } else { 2100 },
            "sourceCommit": "a".repeat(40), "backendSourceCommit": "a".repeat(40)
        });
        if !done {
            data["latestOffer"] = json!({"version":"2.30.2", "sourceCommit":"a".repeat(40), "sequence":2111});
        }
        if !phase.is_empty() {
            data["request"] = json!({"id":"receipt", "phase":phase, "version":"2.30.2",
                "sourceCommit":"a".repeat(40), "snapshotSequence":2111});
        }
        data
    };
    let committed = std::sync::atomic::AtomicBool::new(false);
    let (origin, requests) = spawn_fleet_http_server(move |req| {
        let headers = vec![("x-tot-instance".into(), "studio".into())];
        if req.path == "/api/host-app-update-stage" {
            let body: serde_json::Value = serde_json::from_str(&req.body).unwrap();
            if body["action"] == "commit" {
                assert_eq!(body["requestId"], "receipt");
                committed.store(true, Ordering::SeqCst);
                return (502, "Bad Gateway", headers, b"{}".to_vec());
            }
            assert_eq!(body["action"], "prepare");
        } else if req.path != "/api/host-app-update" {
            return (200, "OK", headers, b"[]".to_vec());
        }
        let phase = if committed.load(Ordering::SeqCst) { "completed" } else { "prepared" };
        (200, "OK", headers, view(phase).to_string().into_bytes())
    });
    let mut surfaces = DesktopSurfacesState::with_stores(
        DesktopClient::new(&origin, "studio", "", None, None).unwrap(),
        AppearanceStore::new(None), fleet_test_env(scratch.path().join("work"), "2.30.2"),
    );
    surfaces.fleet.coordinates_local_host_override = Some(false);
    surfaces.updates_data = Some(UpdatesSnapshot {
        host_update: Some(serde_json::from_value(view("")).unwrap()), ..Default::default()
    });
    let mut rt = Runtime::new(HarnessState { surfaces }, |s: &HarnessState, cx| {
        super::settings_system::settings_updates_body(
            &s.surfaces, |state: &mut HarnessState| &mut state.surfaces,
            &s.surfaces.colors(cx.system_dark()), rune::col().w_full().gap(8.),
        )
    }, (920., 900.), Env::new(false, 1.));
    let mut clock = 0.;
    let key = "updates-start-host";
    rt.frame(1. / 60.);
    click_key(&mut rt, key);
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| !s.preparation_request_pending());
    assert!(rt.state.surfaces.fleet.confirm.is_none() && rt.state.surfaces.fleet.run.is_none());
    rt.update(|_, _| {});
    for _ in 0..15 { rt.frame(1. / 60.); }
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some(key) && e.label.as_deref() == Some("Install")), "{:?} {:?}", rt.state.surfaces.updates_data.as_ref().unwrap().host_update, rt.state.surfaces.fleet.feedback);
    click_key(&mut rt, key);
    assert!(rt.state.surfaces.fleet.confirm.is_none() && rt.state.surfaces.fleet.run.is_some());
    poll_surfaces_until(&mut rt.state.surfaces, &mut clock, |s| s.fleet.run.as_ref().is_some_and(|run| run.all_done()));
    rt.update(|_, _| {});
    for _ in 0..15 { rt.frame(1. / 60.); }
    assert!(rt.elements().iter().any(|e| !e.exiting && e.text.as_deref() == Some("Up to date")));
    assert!(!has_key(&rt, key) && !has_key(&rt, "updates-activity"));
    assert_eq!(requests.lock().unwrap().iter().filter(|r| r.method == "POST").count(), 2);
}

#[test]
fn fleet_preparation_settings_keep_progress_and_cancel_visible_at_two_widths() {
    for width in [380., 920.] {
        let scratch = ScratchDir::new("fleet-stage-controls");
        let (origin, requests) = spawn_fleet_http_server(|req| {
            let headers = vec![("x-tot-instance".into(), "stage-host".into())];
            if req.method == "POST" && req.path == "/api/host-app-update-stage" {
                let body: serde_json::Value = serde_json::from_str(&req.body).unwrap();
                assert_eq!(body["action"], "cancel");
                assert_eq!(body["instanceId"], "stage-host");
                assert_eq!(body["version"], "1.15.0");
                assert_eq!(body["requestId"], "receipt");
                return (200, "OK", headers, json!({
                    "instanceId":"stage-host", "backendVersion":"1.14.1", "appVersion":"1.14.1",
                    "available":true, "staging":true, "request":null
                }).to_string().into_bytes());
            }
            (404, "Not Found", headers, b"{}".to_vec())
        });
        let mut surfaces = DesktopSurfacesState::with_stores(
            DesktopClient::new(&origin, "stage-host", "", None, None).unwrap(),
            AppearanceStore::new(Some(scratch.path().join("appearance.json"))),
            fleet_test_env(scratch.path().join("work"), "1.14.1"),
        );
        surfaces.fleet.coordinates_local_host_override = Some(false);
        surfaces.updates_data = Some(UpdatesSnapshot {
            host_update: Some(serde_json::from_value(json!({
                "instanceId":"stage-host", "backendVersion":"1.14.1", "appVersion":"1.14.1",
                "available":true, "staging":true,
                "request":{"id":"receipt", "version":"1.15.0", "phase":"staging",
                           "detail":"downloading", "progress":42}
            })).unwrap()),
            release_check: Some(Ok(DesktopReleaseCheck {
                available: true, version: Some("1.15.0".into()), ..Default::default()
            })),
            ..Default::default()
        });
        let mut rt = Runtime::new(HarnessState { surfaces }, |s: &HarnessState, cx| {
            super::settings_system::settings_updates_body(
                &s.surfaces, |state: &mut HarnessState| &mut state.surfaces,
                &s.surfaces.colors(cx.system_dark()), rune::col().w_full().gap(8.),
            )
        }, (width, 740.), Env::new(false, 1.));
        rt.frame(1. / 60.);
        assert!(has_key(&rt, "updates-start-host-cancel-prepare"));
        assert!(has_key(&rt, "update-host-progress"));
        assert!(!has_key(&rt, "updates-start-host"));
        click_key(&mut rt, "updates-start-host-cancel-prepare");
        poll_surfaces_until(&mut rt.state.surfaces, &mut 0., |_| {
            requests.lock().unwrap().iter().any(|r| r.path == "/api/host-app-update-stage")
        });
        assert!(!requests.lock().unwrap().iter().any(|r| r.method == "POST" && r.path == "/api/host-app-update"));
    }
}

#[test]
fn native_settings_and_update_popover_capture_fixture() {
    use super::update_notes::{NoteSection, UpdateHistory};
    let mode = std::env::var("TOT_NATIVE_SURFACE").unwrap_or_default();
    let sizes: &[(u32, u32)] = match mode.as_str() {
        "desktop" | "sidebar" => &[(1180, 760)],
        "small" => &[(640, 690)],
        _ => &[(1440, 900), (640, 690), (360, 520)],
    };
    for &(width, height) in sizes {
        let scratch = ScratchDir::new("native-surface");
        let mut state = crate::tests::state("http://127.0.0.1:1", false);
        let mut surfaces = DesktopSurfacesState::with_stores(
            DesktopClient::new("http://127.0.0.1:1", "fixture", "", None, None).unwrap(),
            AppearanceStore::new(None),
            fleet_test_env(scratch.path().join("work"), "1.14.0"),
        );
        surfaces.fleet.coordinates_local_host_override = Some(false);
        surfaces.client_update_phase = ready_desktop_phase(scratch.path(), "1.14.1");
        if let ClientUpdatePhase::Ready { offer, .. } = &mut surfaces.client_update_phase {
            offer.history = UpdateHistory {
                sections: vec![NoteSection {
                    title: "v1.14.1".into(), date_label: None,
                    notes: Some(SanitizedNotes {
                        bold_prefixes: Vec::new(),
                        items: vec!["See installed and available versions at a glance.".into(),
                            "Install a ready update from the sidebar.".into()],
                        more: 0, shortened: false,
                    }),
                    shortened: false, full_notes_url: None,
                }], ..Default::default()
            };
        }
        surfaces.updates_data = Some(UpdatesSnapshot {
            host_update: Some(serde_json::from_value(json!({
                "instanceId": "fixture", "hostName": "Studio host", "backendVersion": "1.14.0", "available": true
            })).unwrap()),
            release_check: Some(Ok(DesktopReleaseCheck::default())),
        });
        state.surfaces = surfaces;
        let mut rt = Runtime::new(state, crate::workspace_view::view, (width as f32, height as f32), Env::new(true, 1.));
        rt.on_key = Some(crate::on_key);
        rt.set_titlebar_inset(76.);
        for bytes in crate::APP_FONTS { rt.add_font(*bytes); }
        rt.set_font_families("Inter", "OpenMono");
        if mode == "sidebar" {
            crate::tests::settle(&mut rt);
            let [x, y, w, h] = crate::tests::find(&rt, "sidebar-update").unwrap();
            let [sx, sy, sw, sh] = crate::tests::find(&rt, "settings").unwrap();
            assert!(x + w <= sx && w == sw && y == sy && h == sh);
            rt.pointer_move(x + w / 2., y + h / 2.);
            crate::tests::settle(&mut rt);
            assert!(crate::tests::find(&rt, "sidebar-update-popover").is_some());
            crate::tests::press(&mut rt, "sidebar-update");
            crate::tests::settle(&mut rt);
            assert!(crate::tests::find(&rt, "sidebar-update-confirm").is_some());
            crate::tests::capture_surface(&mut rt, "Tot - Sidebar update", width, height);
            return;
        }
        rt.update(|s, _| {
            s.surfaces.settings_tab = SettingsTab::Updates;
            s.surfaces.active = Some(DesktopSurface::Settings);
            s.surfaces.updates_data.as_mut().unwrap().release_check = Some(Ok(DesktopReleaseCheck {
                available: true, version: Some("1.14.1".into()), ..Default::default()
            }));
        });
        crate::tests::settle(&mut rt);
        let rect = |key| crate::tests::find(&rt, key).unwrap_or_else(|| panic!("missing {key} at {width}×{height}"));
        let [button_x, button_y, button_w, button_h] = rect("client-updates-install");
        let [_, status_y, _, status_h] = rect("client-updates-status");
        assert!(button_x + button_w <= width as f32 && button_y + button_h <= height as f32);
        assert!(button_y - status_y - status_h <= 12., "install is detached from the status at {width}×{height}");
        let [_, ready_card_y, _, _] = rect("client-updates-card");
        assert!(button_y - ready_card_y <= 78., "the primary action should remain near the top of the card");
        assert_eq!(rt.elements().iter().filter(|el| el.role == "button"
            && el.label.as_deref() == Some("Close settings") && !el.exiting).count(), 1);
        assert_eq!(crate::tests::find(&rt, "settings-nav-narrow").is_some(), width < 740);
        crate::tests::capture_surface(&mut rt, &format!("Tot Settings - {width}x{height}"), width, height);
        let install_calls = Arc::new(Mutex::new(Vec::<String>::new()));
        rt.update(|s, _| {
            let calls = install_calls.clone();
            s.surfaces.fleet.desktop_install_override = Some(Arc::new(move |staged| {
                calls.lock().unwrap().push(staged.version.clone());
                Ok(())
            }));
        });
        crate::tests::press(&mut rt, "client-updates-install");
        assert!(matches!(rt.state.surfaces.client_update_phase, ClientUpdatePhase::Installing { .. }));
        assert!(!rt.state.surfaces.client_update_confirm_install);
        assert!(!rt.state.surfaces.sidebar_update_open());
        assert_eq!(&*install_calls.lock().unwrap(), &["1.14.1"]);
        assert!(rt.state.surfaces.take_pending_quit());
    }
}

#[test]
fn native_updates_show_latest_preview_without_renaming_stable() {
    use sha2::{Digest, Sha256};
    use snapshot_updates::{Snapshot, UpdateChannel, with_installed_build_for_test};
    use update_notes::{NoteSection, UpdateHistory};

    let source = "b".repeat(40);
    let built_at = 1796409915_u64;
    let manifest = serde_json::to_vec(&json!({
        "schemaVersion": 1, "shell": "rune-native", "channel": "snapshot", "version": "2.30.2",
        "sourceRepository": "hapwi/tot", "sourceBranch": "main", "sourceCommit": source,
        "platform": "linux", "arch": "x64", "sequence": 2124,
        "latestPreview": {"nextStable": "2.30.3", "builtAt": built_at},
    })).unwrap();
    let snapshot: Snapshot = serde_json::from_value(json!({
        "schemaVersion": 1, "channel": "snapshot", "sourceRepository": "hapwi/tot", "sourceBranch": "main",
        "sourceCommit": source, "version": "2.30.2", "sequence": 2124, "target": "linux-x64",
        "issuedAt": built_at + 60, "expiresAt": built_at + 180,
        "assets": {
            "manifest": {"name": "Tot-2.30.2-linux-x64.manifest.json", "size": manifest.len(),
                "sha256": hex_lower(&Sha256::digest(&manifest))},
            "archive": {"name": "Tot-2.30.2-linux-x64.zip", "size": 1, "sha256": "c".repeat(64)},
        },
    })).unwrap();
    let snapshot = snapshot.with_preview_manifest_for_test(&manifest);
    for (identity, channel, installed, target, filename) in [
        (r#"{"channel":"snapshot","sourceCommit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sourceDirty":false,"sequence":2123,"latestPreview":{"nextStable":"2.30.3","builtAt":1796409000}}"#,
            UpdateChannel::Latest, "v2.30.3-latest.20261204.183000", Some("v2.30.3-latest.20261204.184515"), "Tot Updates - Latest preview"),
        (r#"{"channel":"release","sourceCommit":"cccccccccccccccccccccccccccccccccccccccc","sourceDirty":false}"#,
            UpdateChannel::Stable, "v2.30.2 · Stable", None, "Tot Updates - Stable"),
    ] {
        with_installed_build_for_test(identity, || {
            let (width, height) = (1220, 780);
            let scratch = ScratchDir::new("latest-preview-surface");
            let mut state = crate::tests::state("http://127.0.0.1:1", false);
            let mut surfaces = DesktopSurfacesState::with_stores(
                DesktopClient::new("http://127.0.0.1:1", "fixture", "", None, None).unwrap(),
                AppearanceStore::new(None), fleet_test_env(scratch.path().join("work"), "2.30.2"),
            );
            surfaces.fleet.coordinates_local_host_override = Some(false);
            surfaces.desktop_update_channel = channel;
            surfaces.settings_tab = SettingsTab::Updates;
            surfaces.active = Some(DesktopSurface::Settings);
            if let Some(label) = target {
                let history = UpdateHistory {
                    sections: vec![NoteSection {
                        title: label.trim_start_matches('v').into(), date_label: None,
                        notes: Some(SanitizedNotes {
                            bold_prefixes: Vec::new(),
                            items: vec!["Latest shows the next Stable version and the UTC build time.".into()],
                            more: 0, shortened: false,
                        }),
                        shortened: false, full_notes_url: None,
                    }],
                    ..Default::default()
                };
                surfaces.apply_background_desktop_check(Ok(Some(ClientUpdateOffer {
                    version: snapshot.version.clone(), release_url: String::new(), snapshot: Some(snapshot.clone()),
                    history, returning_to_stable: false,
                })));
                assert!(!surfaces.latest_notes_load.is_pending());
                assert!(surfaces.latest_notes.is_some());
            }
            state.surfaces = surfaces;
            let mut rt = Runtime::new(state, crate::workspace_view::view, (width as f32, height as f32), Env::new(true, 1.));
            rt.on_key = Some(crate::on_key);
            rt.set_titlebar_inset(76.);
            for bytes in crate::APP_FONTS { rt.add_font(*bytes); }
            rt.set_font_families("Inter", "OpenMono");
            crate::tests::settle(&mut rt);
            let elements = rt.elements();
            let rendered = |key| elements.iter().find(|el| !el.exiting && el.key.as_deref() == Some(key))
                .and_then(|el| el.text.as_deref());
            assert_eq!(rendered("client-updates-installed-version"), Some(installed));
            assert_eq!(rendered("client-updates-target-version"), target);
            crate::tests::capture_surface(&mut rt, filename, width, height);
        });
    }
}
