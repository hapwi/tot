//! Standalone connection: this window's own saved selection, pairing and startup checks.
//!
//! The window keeps a host-on-this-computer selection distinct from a linked device. A linked device
//! pairs on its own through a host pairing link and keeps its own bearer token; it never reads another
//! app's cookies or credentials. Startup re-verifies the pinned instance and narrows its scopes to
//! what the host still grants.
use crate::local_host;
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const NO_LOCAL_HOST: &str = "No Tot host is installed on this computer.";
const STORE_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum Saved {
    /// The Tot host installed on this computer, pinned to the instance that was selected.
    #[serde(rename_all = "camelCase")]
    Host { instance_id: String },
    /// A device paired with another computer's host.
    #[serde(rename_all = "camelCase")]
    Paired {
        endpoint: String,
        instance_id: String,
        device_id: String,
        access_token: String,
        scopes: Vec<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    version: u32,
    #[serde(flatten)]
    saved: Saved,
}

pub fn config_dir() -> Result<PathBuf, String> {
    if let Some(root) = tot_rune::development_directory() {
        return Ok(root);
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or("HOME is not set.")?;
    Ok(if cfg!(target_os = "macos") {
        home.join("Library/Application Support/tot-rune")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home.join(".config"))
            .join("tot-rune")
    })
}
fn store_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("connection.json"))
}

pub fn load() -> Result<Option<Saved>, String> {
    load_from(&store_path()?)
}
fn load_from(path: &Path) -> Result<Option<Saved>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("The saved Tot connection could not be read.".into()),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // The folder is created private to this user; the file must be owned alike and unshared.
        let owner = path
            .parent()
            .and_then(|dir| fs::metadata(dir).ok())
            .map(|dir| dir.uid());
        if !meta.is_file() || meta.mode() & 0o077 != 0 || Some(meta.uid()) != owner {
            return Err(format!(
                "The saved Tot connection at {} is not private to you. It was left unchanged; run tot-rune --forget and pair again.",
                path.display()
            ));
        }
    }
    #[cfg(not(unix))]
    if !meta.is_file() {
        return Err("The saved Tot connection could not be read.".into());
    }
    let text =
        fs::read_to_string(path).map_err(|_| "The saved Tot connection could not be read.")?;
    let stored: Stored = serde_json::from_str(&text).map_err(
        |_| "The saved Tot connection is invalid. Run tot-rune --forget and choose it again.",
    )?;
    if stored.version != STORE_VERSION {
        return Err(
            "The saved Tot connection was written by a newer Tot. It was left unchanged.".into(),
        );
    }
    Ok(Some(stored.saved))
}

pub fn save(saved: &Saved) -> Result<(), String> {
    save_to(&store_path()?, saved)
}
fn save_to(path: &Path, saved: &Saved) -> Result<(), String> {
    let dir = path.parent().ok_or("Invalid connection path.")?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(dir)
        .map_err(|_| "Could not create the Tot connection folder.")?;
    let text = serde_json::to_string_pretty(&Stored {
        version: STORE_VERSION,
        saved: saved.clone(),
    })
    .map_err(|e| e.to_string())?;
    let staged = dir.join(format!("connection.json.next-{}", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options
        .open(&staged)
        .and_then(|mut file| {
            file.write_all(format!("{text}\n").as_bytes())
                .and_then(|()| file.sync_all())
        })
        .and_then(|()| fs::rename(&staged, path));
    if written.is_err() {
        let _ = fs::remove_file(&staged);
        return Err("Could not save the Tot connection.".into());
    }
    Ok(())
}

pub fn forget() -> Result<(), String> {
    match fs::remove_file(store_path()?) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err("Could not remove the saved Tot connection.".into())
        }
        _ => Ok(()),
    }
}

/// Selects this computer's installed host and saves its instance. An existing pairing is replaced
/// only after the host receipt is read successfully.
pub fn select_local_host() -> Result<Saved, &'static str> {
    let receipt = local_host::receipt()?.ok_or(NO_LOCAL_HOST)?;
    let saved = Saved::Host {
        instance_id: receipt.instance_id,
    };
    save(&saved).map_err(|_| "Could not save the Tot connection.")?;
    Ok(saved)
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0., |d| d.as_millis() as f64)
}
fn token_shaped(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn client() -> Result<&'static Client, String> {
    static CLIENT: std::sync::OnceLock<Result<Client, String>> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .pool_idle_timeout(Duration::from_secs(20))
                .tcp_keepalive(Duration::from_secs(10))
                .tcp_nodelay(true)
                .timeout(Duration::from_secs(15))
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}
/// The serialized origin of an HTTPS address with no path, query, fragment or credentials.
fn https_origin(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.host().is_some()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Invitation {
    protocol: String,
    endpoint: String,
    instance_id: String,
    origin: String,
    code: String,
    expires_at: f64,
}

/// Mirrors the host's own pairing link reader: the invitation travels in the URL fragment.
fn read_link(value: &str) -> Result<Invitation, String> {
    const INVALID: &str = "This pairing link is invalid or expired. Create a new one on your host.";
    if value.len() > 8192 {
        return Err("Paste a Tot pairing link.".into());
    }
    let url = Url::parse(value.trim()).map_err(|_| "Paste the pairing link from your Tot host.")?;
    let fragment = url
        .fragment()
        .ok_or("Paste the pairing link from your Tot host.")?;
    let params = Url::parse(&format!("tot:?{fragment}")).map_err(|_| INVALID)?;
    let encoded = params
        .query_pairs()
        .find(|(key, _)| key == "tot-pair")
        .map(|(_, value)| value.into_owned())
        .ok_or("Paste the pairing link from your Tot host.")?;
    let invitation: Invitation = serde_json::from_str(&encoded).map_err(|_| INVALID)?;
    let link_origin = url.origin().ascii_serialization();
    if invitation.protocol != "tot-pairing-v1"
        || invitation.instance_id.is_empty()
        || !token_shaped(&invitation.code)
        || !invitation.expires_at.is_finite()
        || invitation.expires_at <= now_ms()
        || invitation.origin != link_origin
        || url.path() != "/"
        || url.query().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || https_origin(&invitation.endpoint).as_deref() != Some(link_origin.as_str())
    {
        return Err(INVALID.into());
    }
    Ok(invitation)
}

fn device_label() -> String {
    let name = fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .and_then(|out| String::from_utf8(out.stdout).ok())
        })
        .map(|name| name.trim().chars().take(64).collect::<String>())
        .filter(|name| !name.is_empty());
    name.unwrap_or_else(|| "Tot desktop".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairedDevice {
    device_id: String,
    instance_id: String,
    endpoint: String,
    origin: String,
    scopes: Vec<String>,
    expires_at: Option<f64>,
    #[serde(default)]
    revoked_at: Option<f64>,
}
impl PairedDevice {
    fn active_for(&self, endpoint: &str, instance: &str) -> bool {
        self.instance_id == instance
            && self.endpoint == endpoint
            && self.origin == endpoint
            && self.revoked_at.is_none()
            && self
                .expires_at
                .is_none_or(|at| at.is_finite() && at > now_ms())
            && self.scopes.iter().any(|s| s == "read")
    }
}

/// Exchanges a single-use host invitation for this window's own device credential.
pub fn pair(link: &str) -> Result<Saved, String> {
    let invitation = read_link(link)?;
    let endpoint = https_origin(&invitation.endpoint).ok_or("Invalid pairing link.")?;
    let response = client()?
        .post(format!("{endpoint}/pairing/exchange"))
        .header("content-type", "application/json")
        .header("origin", &endpoint)
        .header("x-tot-instance", &invitation.instance_id)
        .body(json!({ "code": invitation.code, "deviceLabel": device_label() }).to_string())
        .send()
        .map_err(
            |_| "Could not reach the Tot host. Connect both computers to Tailscale and try again.",
        )?;
    if !response.status().is_success() {
        return Err(
            "The host did not approve this pairing link. Create a new link on the host.".into(),
        );
    }
    let signed = response
        .headers()
        .get("x-tot-instance")
        .and_then(|v| v.to_str().ok())
        == Some(invitation.instance_id.as_str());
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Exchanged {
        #[serde(flatten)]
        device: PairedDevice,
        access_token: String,
    }
    let exchanged: Exchanged = response
        .json()
        .map_err(|_| "The host returned an unreadable pairing response.")?;
    if !signed
        || !exchanged
            .device
            .active_for(&endpoint, &invitation.instance_id)
        || !token_shaped(&exchanged.access_token)
    {
        return Err("The host identity does not match the pairing link.".into());
    }
    Ok(Saved::Paired {
        endpoint,
        instance_id: invitation.instance_id,
        device_id: exchanged.device.device_id,
        access_token: exchanged.access_token,
        scopes: exchanged.device.scopes,
    })
}

/// Scopes the window may use: those it was paired with that the host still grants.
fn pinned_scopes(paired: &[String], granted: &[String]) -> Vec<String> {
    paired
        .iter()
        .filter(|s| granted.contains(s))
        .cloned()
        .collect()
}

/// Why a saved pairing couldn't be confirmed at launch.
#[derive(Debug)]
enum Unverified {
    /// The host didn't answer (offline, restarting, updating, or behind a proxy that has nothing
    /// to forward to yet). The window opens on the saved access and reconnects on its own.
    Unreachable,
    /// The host answered and refused this pairing. Only pairing again fixes it.
    Refused(String),
}

impl From<String> for Unverified {
    fn from(message: String) -> Self {
        Self::Refused(message)
    }
}
impl From<&str> for Unverified {
    fn from(message: &str) -> Self {
        Self::Refused(message.into())
    }
}

fn verify_paired(
    endpoint: &str,
    instance_id: &str,
    device_id: &str,
    access_token: &str,
    scopes: &[String],
) -> Result<Vec<String>, Unverified> {
    const CHANGED: &str = "The paired host or device changed. Pair this computer again.";
    if https_origin(endpoint).as_deref() != Some(endpoint)
        || instance_id.is_empty()
        || device_id.is_empty()
        || !token_shaped(access_token)
    {
        return Err(CHANGED.into());
    }
    let response = client()?
        .get(format!("{endpoint}/api/machines"))
        .timeout(Duration::from_secs(2))
        .header("origin", endpoint)
        .header("x-tot-instance", instance_id)
        .bearer_auth(access_token)
        .send()
        .map_err(|_| Unverified::Unreachable)?;
    if response.status().is_server_error() {
        return Err(Unverified::Unreachable);
    }
    if response.status().as_u16() == 401 {
        return Err(
            "This computer's access to the host expired or was revoked. Pair it again.".into(),
        );
    }
    if !response.status().is_success() {
        return Err("The paired Tot host did not accept this computer. Pair it again.".into());
    }
    if response
        .headers()
        .get("x-tot-instance")
        .and_then(|v| v.to_str().ok())
        != Some(instance_id)
    {
        return Err(CHANGED.into());
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CurrentHost {
        current_device_id: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Machines {
        instance_id: String,
        host: CurrentHost,
        devices: Vec<PairedDevice>,
    }
    let machines: Machines = response.json().map_err(|_| CHANGED)?;
    let device = machines
        .devices
        .iter()
        .find(|row| Some(&row.device_id) == machines.host.current_device_id.as_ref());
    match device {
        Some(device)
            if machines.instance_id == instance_id
                && device.device_id == device_id
                && device.active_for(endpoint, instance_id) =>
        {
            Ok(pinned_scopes(scopes, &device.scopes))
        }
        _ => Err(CHANGED.into()),
    }
}

/// A host-on-this-computer selection has no device token or scope list: it is the host.
pub fn local_record(receipt: &local_host::Receipt) -> Value {
    json!({ "endpoint": receipt.origin, "localInstanceId": receipt.instance_id, "desktopNavigation": false })
}

/// Re-verifies the paired device and returns its workspace record.
pub fn paired_record(saved: Saved) -> Result<Value, String> {
    match saved {
        Saved::Host { .. } => unreachable!("local hosts open through desktop startup"),
        Saved::Paired {
            endpoint,
            instance_id,
            device_id,
            access_token,
            scopes,
        } => {
            // Like T3 Code's remote environments: a host that is briefly away (restarting,
            // updating, network changing) never sends this computer back to setup. The host
            // still checks this token on every request once it answers.
            let scopes = match verify_paired(&endpoint, &instance_id, &device_id, &access_token, &scopes) {
                Ok(scopes) => scopes,
                Err(Unverified::Unreachable) => scopes,
                Err(Unverified::Refused(message)) => return Err(message),
            };
            if !scopes.iter().any(|s| s == "read") {
                return Err("Read access is required. Pair this computer again.".into());
            }
            Ok(json!({
                    "endpoint": endpoint,
                    "instanceId": instance_id,
                    "deviceId": device_id,
                    "accessToken": access_token,
                    "scopes": scopes,
                    "desktopNavigation": false,
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(expires_at: f64, endpoint: &str, origin: &str) -> String {
        let invitation = json!({
            "protocol": "tot-pairing-v1",
            "endpoint": endpoint,
            "instanceId": "instance-1",
            "origin": origin,
            "label": "Laptop",
            "code": "a".repeat(43),
            "expiresAt": expires_at,
        })
        .to_string();
        let mut url = Url::parse("https://host.example.ts.net/").unwrap();
        url.set_fragment(Some(&format!("tot-pair={}", urlencode(&invitation))));
        url.to_string()
    }
    fn urlencode(value: &str) -> String {
        value
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    }

    #[test]
    fn reads_a_valid_pairing_link() {
        let host = "https://host.example.ts.net";
        let invitation = read_link(&link(now_ms() + 60_000., host, host)).unwrap();
        assert_eq!(invitation.instance_id, "instance-1");
    }

    #[test]
    fn refuses_expired_or_mismatched_links() {
        let host = "https://host.example.ts.net";
        assert!(read_link(&link(now_ms() - 1., host, host)).is_err());
        assert!(read_link(&link(now_ms() + 60_000., "https://other.ts.net", host)).is_err());
        assert!(
            read_link(&link(
                now_ms() + 60_000.,
                "http://host.example.ts.net",
                host
            ))
            .is_err()
        );
        assert!(read_link("https://host.example.ts.net/").is_err());
    }

    #[test]
    fn an_offline_host_preserves_the_saved_pairing_and_read_requirement() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("https://{}", listener.local_addr().unwrap());
        drop(listener);
        let saved = |scopes| Saved::Paired {
            endpoint: endpoint.clone(),
            instance_id: "test-host".into(),
            device_id: "test-device".into(),
            access_token: "t".repeat(43),
            scopes,
        };
        let record = paired_record(saved(vec!["read".into()])).expect("open the offline workspace");
        assert_eq!(record["endpoint"], endpoint);
        assert_eq!(record["instanceId"], "test-host");
        assert_eq!(record["scopes"], json!(["read"]));
        assert!(paired_record(saved(vec![])).is_err());
    }

    #[test]
    fn never_widens_paired_scopes() {
        let paired = vec!["read".to_owned(), "chat:write".to_owned()];
        let granted = vec![
            "read".to_owned(),
            "agents:operate".to_owned(),
            "settings:write".to_owned(),
        ];
        assert_eq!(pinned_scopes(&paired, &granted), vec!["read".to_owned()]);
    }

    #[test]
    fn saves_privately_and_round_trips() {
        let dir =
            std::env::temp_dir().join(format!("tot-rune-connection-{}", uuid::Uuid::new_v4()));
        let path = dir.join("connection.json");
        assert_eq!(load_from(&path).unwrap(), None);
        let saved = Saved::Paired {
            endpoint: "https://host.example.ts.net".into(),
            instance_id: "instance-1".into(),
            device_id: "device-1".into(),
            access_token: "a".repeat(43),
            scopes: vec!["read".into()],
        };
        save_to(&path, &saved).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(load_from(&path).unwrap_err().contains("not private"));
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert_eq!(load_from(&path).unwrap(), Some(saved));
        save_to(
            &path,
            &Saved::Host {
                instance_id: "local".into(),
            },
        )
        .unwrap();
        assert_eq!(
            load_from(&path).unwrap(),
            Some(Saved::Host {
                instance_id: "local".into()
            })
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
