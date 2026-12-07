//! The selected local host's desktop executes version-specific update requests from its devices.
use super::{DesktopClient, models::HostUpdateView, self_update::*, snapshot_updates::UpdateChannel};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum HostUpdateInstallError {
    Failed(String),
    WaitingForWork { reason: String },
}

impl From<String> for HostUpdateInstallError {
    fn from(reason: String) -> Self { Self::Failed(reason) }
}

impl From<&str> for HostUpdateInstallError {
    fn from(reason: &str) -> Self { reason.to_owned().into() }
}

impl From<HostUpdateInstallError> for String {
    fn from(error: HostUpdateInstallError) -> Self {
        match error {
            HostUpdateInstallError::Failed(reason) | HostUpdateInstallError::WaitingForWork { reason } => reason,
        }
    }
}

type HostInstall<'a> = dyn Fn(&Path, &str, bool, Option<&dyn Fn() -> Result<(), String>>) -> Result<(), HostUpdateInstallError>
    + Send + Sync + 'a;

static ON_RELAUNCH: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
pub(crate) fn on_relaunch(handler: impl Fn() + Send + Sync + 'static) {
    let _ = ON_RELAUNCH.set(Box::new(handler));
}

static RELAUNCH: AtomicBool = AtomicBool::new(false);
static APP_HANDOFF: Mutex<()> = Mutex::new(());
pub(crate) fn relaunch_requested() -> bool {
    RELAUNCH.load(Ordering::Acquire)
}

pub(crate) fn quit_when_idle(check: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let busy = || "Tot is applying an update. Wait for it to reopen.".to_owned();
    let _handoff = APP_HANDOFF.try_lock().map_err(|_| busy())?;
    if relaunch_requested() { return Err(busy()); }
    check()
}

struct LocalInstall {
    staged: StagedUpdate,
    reply: mpsc::Sender<Result<(), String>>,
}
static LOCAL_INSTALL: OnceLock<mpsc::Sender<LocalInstall>> = OnceLock::new();
/// True when this desktop is running on the same computer as the local host, but a separate
/// local hosting desktop process (such as the Linux background hosting session) holds the updater lease.
static DELEGATED_TO_LOCAL_CONTROLLER: AtomicBool = AtomicBool::new(false);

pub(super) fn coordinates_local_host() -> bool {
    LOCAL_INSTALL.get().is_some() && !DELEGATED_TO_LOCAL_CONTROLLER.load(Ordering::Acquire)
}

pub(super) fn shares_local_host() -> bool {
    LOCAL_INSTALL.get().is_some()
}

pub(super) fn delegated_to_local_host_controller() -> bool {
    LOCAL_INSTALL.get().is_some() && DELEGATED_TO_LOCAL_CONTROLLER.load(Ordering::Acquire)
}

pub(super) fn install_local(staged: StagedUpdate) -> Result<(), String> {
    let (reply, result) = mpsc::channel();
    let stopped = || "The hosting desktop updater stopped. Reopen Tot to retry.".to_owned();
    LOCAL_INSTALL
        .get()
        .ok_or_else(stopped)?
        .send(LocalInstall { staged, reply })
        .map_err(|_| stopped())?;
    result.recv().map_err(|_| stopped())?
}

#[derive(Clone)]
struct Controller {
    client: DesktopClient,
    instance: String,
    id: String,
    env: ClientUpdateEnvironment,
}

struct PreparedHost {
    staged: StagedUpdate,
    bundle: PathBuf,
}

impl Controller {
    fn report(&self, fields: Value) -> Result<HostUpdateView, String> {
        let path = "/api/host-app-update";
        let mut body = json!({"action":"controller","instanceId":self.instance,"id":self.id,"version":self.env.app_version,"staging":true});
        let build = super::snapshot_updates::installed_build();
        match build.channel.as_str() {
            "snapshot" => body["installedChannel"] = json!("latest"),
            "release" => body["installedChannel"] = json!("stable"),
            _ => {}
        }
        if build.channel == "snapshot" || UpdateChannel::load(&self.env.channel_state_dir()) == UpdateChannel::Latest {
            body["channel"] = json!("latest");
        }
        if !build.source_dirty && super::snapshot_updates::is_commit(&build.source_commit) {
            body["sourceCommit"] = json!(build.source_commit);
        }
        if let Some(fields) = fields.as_object() {
            for (key, value) in fields {
                body[key] = value.clone();
            }
        }
        let view: HostUpdateView = self.client.post_json(path, &body)?;
        if view.instance_id != self.instance {
            return Err("The local Tot host changed.".into());
        }
        Ok(view)
    }
    fn phase(&self, id: &str, version: &str, phase: &str) -> Result<(), String> {
        let view = self.report(json!({"requestId":id,"phase":phase}))?;
        if !view.request.is_some_and(|r| {
            r.id == id
                && r.version == version
                && (r.phase == phase
                    || (r.phase == "completed"
                        && view.backend_version == version
                        && self.env.app_version == version))
        }) {
            return Err("The hosting computer's update request changed.".into());
        }
        Ok(())
    }
    fn activate_when_ready(
        &self,
        progress: &DownloadProgressTracker,
        mut activate: impl FnMut() -> Result<(), HostUpdateInstallError>,
    ) -> Result<(), String> {
        loop {
            progress.check_cancelled()?;
            match activate() {
                Ok(()) => return Ok(()),
                Err(HostUpdateInstallError::Failed(reason)) => return Err(reason),
                Err(HostUpdateInstallError::WaitingForWork { .. }) => {
                    progress.set(0, DownloadStage::WaitingForProviderSession);
                    thread::sleep(Duration::from_secs(5));
                }
            }
        }
    }
    fn apply(
        &self,
        id: &str,
        version: &str,
        bundle: &Path,
        progress: &DownloadProgressTracker,
        install: &HostInstall<'_>,
    ) -> Result<(), String> {
        self.phase(id, version, "downloading")?;
        if self.env.app_version == version {
            return self.activate_when_ready(progress, || {
                self.phase(id, version, "installing")?;
                install(bundle, version, false, None)
            });
        }
        let offer = check_client_update(&self.client, &self.env.app_version, false)?;
        if !offer.is_some_and(|offer| offer.version == version) {
            return Err("The requested Tot release is no longer offered.".into());
        }
        let staged = stage_client_update(&self.client, &self.env, version, progress)?;
        let result = self.activate(id, &staged, progress, install);
        if result.is_err() {
            let _ = std::fs::remove_dir_all(&staged.stage_dir);
        }
        result
    }
    fn activate(
        &self,
        id: &str,
        staged: &StagedUpdate,
        progress: &DownloadProgressTracker,
        install: &HostInstall<'_>,
    ) -> Result<(), String> {
        let bundle = self.bundled_host(staged)?;
        self.activate_when_ready(progress, || self.activate_bundle(id, staged, &bundle, install))
    }

    fn prepare(
        &self,
        id: &str,
        version: &str,
        progress: &DownloadProgressTracker,
    ) -> Result<PreparedHost, String> {
        self.phase(id, version, "staging")?;
        let staged = stage_client_update(&self.client, &self.env, version, progress)?;
        let result = self.bundled_host(&staged).and_then(|bundle| {
            progress.check_cancelled()?;
            let metadata: Value = serde_json::from_slice(&std::fs::read(bundle.join("tot-host-release.json"))
                .map_err(|_| "The staged package has no host identity.")?)
                .map_err(|_| "The staged package has an invalid host identity.")?;
            if metadata["product"] != "Tot" || metadata["version"] != version
                || metadata["platform"].as_str() != self.env.platform.platform_str()
                || metadata["arch"].as_str() != self.env.platform.arch_str()
                || !metadata["sourceCommit"].as_str().is_some_and(super::snapshot_updates::is_commit)
            {
                return Err("The bundled host does not match the verified desktop release.".into());
            }
            Ok(bundle)
        });
        match result {
            Ok(bundle) => Ok(PreparedHost { staged, bundle }),
            Err(error) => {
                let _ = std::fs::remove_dir_all(&staged.stage_dir);
                Err(error)
            }
        }
    }

    fn bundled_host(&self, staged: &StagedUpdate) -> Result<PathBuf, String> {
        let bundle = match &self.env.target {
            InstallTarget::MacApp { .. } => {
                staged.staged_payload.join("Contents/Resources/app/host")
            }
            InstallTarget::LinuxBundleDir { .. } => {
                staged.staged_payload.join("resources/app/host")
            }
            InstallTarget::LinuxAppImage { .. } => {
                let host = staged.stage_dir.join("squashfs-root/resources/app/host");
                if host.is_dir() {
                    return Ok(host);
                }
                // Older local stages may contain only the verified AppImage.
                let status = std::process::Command::new(&staged.staged_payload)
                    .args(["--appimage-extract"])
                    .env_remove("APPIMAGE_EXTRACT_AND_RUN")
                    .env_remove("APPIMAGE")
                    .env_remove("APPDIR")
                    .current_dir(&staged.stage_dir)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .status()
                    .map_err(|error| {
                        if !staged.staged_payload.exists() {
                            "The verified AppImage is no longer available. Prepare the update again.".into()
                        } else {
                            format!("Could not open the verified AppImage ({error}).")
                        }
                    })?;
                if !status.success() {
                    return Err("Could not extract the verified host files.".into());
                }
                host
            }
            _ => return Err("This desktop installation cannot update its bundled host.".into()),
        };
        Ok(bundle)
    }

    fn activate_bundle(
        &self,
        id: &str,
        staged: &StagedUpdate,
        new_bundle: &Path,
        install: &HostInstall<'_>,
    ) -> Result<(), HostUpdateInstallError> {
        let _handoff = APP_HANDOFF.try_lock().map_err(|_| "Tot is already updating or checking whether it can quit.")?;
        let version = &staged.version;
        if !staged.staged_payload.exists() || !new_bundle.is_dir() {
            return Err("The verified update files are no longer available. Prepare the update again.".into());
        }
        if let Some(target) = &staged.stable_return {
            let metadata: Value = serde_json::from_slice(&std::fs::read(new_bundle.join("tot-host-release.json"))
                .map_err(|_| "The Stable package has no host identity.")?)
                .map_err(|_| "The Stable package has an invalid host identity.")?;
            if metadata["version"] != *version || metadata["sourceCommit"] != target.source_commit {
                return Err("The bundled Stable host does not match the verified desktop release.".into());
            }
        }
        self.phase(id, version, "installing")?;
        install(new_bundle, version, staged.stable_return.is_some(), Some(&|| {
            start_update_helper(&self.env, staged, std::process::id())
        }))?;
        RELAUNCH.store(true, Ordering::Release);
        if let Some(quit) = ON_RELAUNCH.get() {
            quit();
        }
        Ok(())
    }
}

pub fn start_host_update_controller(
    endpoint: String,
    instance: String,
    bundle: PathBuf,
    install: impl Fn(&Path, &str, bool, Option<&dyn Fn() -> Result<(), String>>) -> Result<(), HostUpdateInstallError> + Send + Sync + 'static,
) {
    let env = ClientUpdateEnvironment::detect();
    if env.manual_reason.is_some()
        || !matches!(
            env.target,
            InstallTarget::MacApp { .. }
                | InstallTarget::LinuxAppImage { .. }
                | InstallTarget::LinuxBundleDir { .. }
        )
    {
        return;
    }
    let Ok(url) = reqwest::Url::parse(&endpoint) else {
        return;
    };
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"))
        || instance.is_empty()
    {
        return;
    }
    let Ok(client) = DesktopClient::new(&endpoint, "", "", None, None) else {
        return;
    };
    let controller = Controller {
        client,
        instance,
        id: uuid::Uuid::new_v4().to_string(),
        env,
    };
    let (local, incoming) = mpsc::channel();
    if LOCAL_INSTALL.set(local).is_err() {
        return;
    }
    let install = Arc::new(install);
    thread::spawn(move || {
        let (done, rx) = mpsc::channel::<Result<Option<PreparedHost>, String>>();
        let mut active: Option<(String, DownloadProgressTracker)> = None;
        let mut prepared: Option<(String, PreparedHost)> = None;
        let mut last_error: Option<(String, String)> = None;
        loop {
            if let Ok(result) = rx.try_recv() {
                if let Some((id, _)) = active.take() {
                    match result {
                        Ok(Some(stage)) => prepared = Some((id, stage)),
                        Ok(None) => {}
                        Err(error) => last_error = Some((id, error)),
                    }
                }
            }
            let report = if let Some((id, error)) = &last_error {
                json!({"requestId":id,"phase":"error","error":error})
            } else if let Some((id, _)) = &prepared {
                json!({"requestId":id,"phase":"prepared"})
            } else if let Some((id, progress)) = &active {
                let (percent, stage) = progress.snapshot();
                let mut report = json!({"requestId":id,"detail":stage.label()});
                if stage == DownloadStage::Downloading {
                    report["progress"] = json!(percent);
                }
                report
            } else {
                json!({})
            };
            match controller.report(report) {
                Ok(view) => {
                    DELEGATED_TO_LOCAL_CONTROLLER.store(false, Ordering::Release);
                    last_error = None;
                    if let Some((id, progress)) = &active
                        && view.request.as_ref().is_none_or(|r| r.id != *id || r.phase == "error")
                    {
                        progress.cancel();
                    }
                    if let Some((id, stage)) = prepared.take() {
                        match view.request.as_ref().filter(|r| r.id == id && r.version == stage.staged.version)
                            .map(|r| r.phase.as_str())
                        {
                            Some("prepared") => prepared = Some((id, stage)),
                            Some("committing") => {
                                let progress = DownloadProgressTracker::default();
                                active = Some((id.clone(), progress.clone()));
                                let (owner, install, done) = (controller.clone(), install.clone(), done.clone());
                                thread::spawn(move || {
                                    let result = owner.activate_when_ready(&progress, ||
                                        owner.activate_bundle(&id, &stage.staged, &stage.bundle, &*install));
                                    if result.is_err() {
                                        let _ = std::fs::remove_dir_all(&stage.staged.stage_dir);
                                    }
                                    let _ = done.send(result.map(|()| None));
                                });
                            }
                            _ => { let _ = std::fs::remove_dir_all(&stage.staged.stage_dir); }
                        }
                    }
                    if active.is_none()
                        && prepared.is_none()
                        && !relaunch_requested()
                        && let Some(request) = view.request.filter(|r| {
                            r.source_commit.is_none() && (r.phase == "queued" || r.phase == "preparing" || r.phase == "committing"
                                || (r.phase == "installing"
                                    && r.version == controller.env.app_version
                                    && view.backend_version != r.version))
                        })
                    {
                        let progress = DownloadProgressTracker::default();
                        active = Some((request.id.clone(), progress.clone()));
                        let (owner, install, bundle, done) = (
                            controller.clone(),
                            install.clone(),
                            bundle.clone(),
                            done.clone(),
                        );
                        thread::spawn(move || {
                            let result = if request.phase == "preparing" {
                                owner.prepare(&request.id, &request.version, &progress).map(Some)
                            } else if request.phase == "committing" {
                                Err("The prepared files are no longer available. Prepare the update again.".into())
                            } else if request.phase == "installing" {
                                // A verified desktop reopened before its matching backend finished.
                                owner.activate_when_ready(&progress, || {
                                    owner.phase(&request.id, &request.version, "installing")?;
                                    install(&bundle, &request.version, false, None)
                                }).map(|()| None)
                            } else {
                                owner.apply(
                                    &request.id,
                                    &request.version,
                                    &bundle,
                                    &progress,
                                    &*install,
                                ).map(|()| None)
                            };
                            let _ = done.send(result);
                        });
                    }
                }
                Err(err) if err.contains("Another hosting desktop owns the updater") => {
                    DELEGATED_TO_LOCAL_CONTROLLER.store(true, Ordering::Release);
                }
                Err(_) => {}
            }
            if let Ok(local) = incoming.recv_timeout(Duration::from_secs(2)) {
                if active.is_some() || prepared.is_some() || last_error.is_some() || relaunch_requested() {
                    let _ = local.reply.send(Err(
                        "A host update is already in progress. Check Host updates for its status."
                            .into(),
                    ));
                    continue;
                }
                let version = &local.staged.version;
                let mut target = json!({"localTarget":version});
                let stable = local.staged.stable_return.as_ref();
                if let Some(commit) = local.staged.snapshot_commit.as_ref().or_else(|| stable.map(|target| &target.source_commit)) {
                    target["localTargetCommit"] = json!(commit);
                }
                if stable.is_some() {
                    if UpdateChannel::load(&controller.env.channel_state_dir()) != UpdateChannel::Stable {
                        let _ = local.reply.send(Err("Choose Stable and check for updates again.".into()));
                        continue;
                    }
                    target["localReturnToStable"] = json!(true);
                }
                let claimed = controller
                    .report(target)
                    .and_then(|view| {
                        view.request
                            .filter(|r| r.version == *version && r.phase == "installing"
                                && r.source_commit.as_ref() == local.staged.snapshot_commit.as_ref().or_else(|| stable.map(|target| &target.source_commit))
                                && r.return_to_stable == stable.is_some())
                            .ok_or_else(|| {
                                "The host did not accept this desktop update.".to_owned()
                            })
                    });
                match claimed {
                    Ok(request) => {
                        let progress = DownloadProgressTracker::default();
                        active = Some((request.id.clone(), progress.clone()));
                        let (owner, install, done) =
                            (controller.clone(), install.clone(), done.clone());
                        thread::spawn(move || {
                            let result = owner.activate(&request.id, &local.staged, &progress, &*install);
                            let _ = done.send(result.clone().map(|()| None));
                            let _ = local.reply.send(result);
                        });
                    }
                    Err(error) => {
                        let _ = local.reply.send(Err(error));
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_surfaces::tests::spawn_disposable_http;
    use std::sync::Mutex;

    #[test]
    fn phone_requested_backend_update_installs_only_the_pinned_release_and_instance() {
        let operations = Arc::new(Mutex::new(Vec::<String>::new()));
        let http_ops = operations.clone();
        let (url, server) = spawn_disposable_http(move |method, path, data| {
            if path == "/__shutdown" {
                return (200, "{}".into());
            }
            assert_eq!(path, "/api/host-app-update");
            let mut phases = http_ops.lock().unwrap();
            if method == "POST" {
                let body: Value = serde_json::from_str(data).unwrap();
                if body["instanceId"] != "phone-host" {
                    return (409, json!({"error":"The local Tot host changed."}).to_string());
                }
                assert_eq!(body["action"], "controller");
                assert_eq!(body["requestId"], "phone-request");
                phases.push(body["phase"].as_str().unwrap().to_owned());
            }
            (
                200,
                json!({"instanceId":"phone-host","backendVersion":"0.79.0",
                "available":true,"request":{"id":"phone-request","version":"0.81.0",
                    "phase":phases.last().map(String::as_str).unwrap_or("queued")}})
                .to_string(),
            )
        });
        let mut owner = Controller {
            client: DesktopClient::new(&url, "", "", None, None).unwrap(),
            env: ClientUpdateEnvironment::detect(),
            instance: "phone-host".into(),
            id: "local-window".into(),
        };
        owner.env.app_version = "0.81.0".into();
        let bundle = Path::new("/fixture/host");
        let progress = DownloadProgressTracker::default();
        let deferred = AtomicBool::new(false);
        owner
            .apply(
                "phone-request",
                "0.81.0",
                bundle,
                &progress,
                &|path, version, stable_return, relaunch| {
                    assert!(!stable_return);
                    assert!(relaunch.is_none());
                    assert_eq!(path, bundle);
                    assert_eq!(version, "0.81.0");
                    if !deferred.swap(true, Ordering::SeqCst) {
                        return Err(HostUpdateInstallError::WaitingForWork { reason: WAITING_FOR_PROVIDER_SESSION.into() });
                    }
                    assert_eq!(progress.snapshot().1.label(), WAITING_FOR_PROVIDER_SESSION);
                    operations.lock().unwrap().push("install host".into());
                    Ok(())
                },
            )
            .unwrap();
        owner.instance = "replacement".into();
        assert!(
            owner
                .apply(
                    "phone-request",
                    "0.81.0",
                    bundle,
                    &Default::default(),
                    &|_, _, _, _| panic!()
                )
                .is_err()
        );
        assert_eq!(
            *operations.lock().unwrap(),
            ["downloading", "installing", "installing", "install host"]
        );
        reqwest::blocking::get(format!("{url}/__shutdown")).unwrap();
        server.join().unwrap();
    }
}
