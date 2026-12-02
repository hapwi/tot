//! The Tot host installed on this computer: its receipt, identity and service lifecycle.
//!
//! This reuses the installed host's own lifecycle. If a Tot app already supervises the host, the
//! window asks that supervisor to start it. Otherwise the window supervises the same installed
//! service specs for as long as it runs, and stops them, server first, when it closes. It never
//! installs, migrates, updates or selects a host version.
use crate::supervisor::{self, Supervisor};
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::Deserialize;
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub struct Receipt {
    pub origin: String,
    pub instance_id: String,
    base: PathBuf,
}

pub fn host_base() -> Result<PathBuf, &'static str> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or("HOME is not set.")?;
    Ok(if cfg!(target_os = "macos") {
        home.join("Library/Application Support/tot-host")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home.join(".local/share"))
            .join("tot-host")
    })
}

/// The loopback origin a host receipt may name: `http://127.0.0.1:<port>`.
fn loopback_origin(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

pub fn receipt() -> Result<Option<Receipt>, &'static str> {
    let base = host_base()?;
    let text = match std::fs::read_to_string(base.join("installation.json")) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("The local Tot host receipt could not be read. Its files were preserved.");
        }
    };
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        origin: String,
        #[serde(default)]
        instance_id: String,
    }
    let raw: Raw = serde_json::from_str(&text)
        .map_err(|_| "The local Tot host receipt is invalid. Its files were preserved.")?;
    let origin =
        loopback_origin(&raw.origin).ok_or("The local host receipt has an invalid address.")?;
    if raw.instance_id.is_empty() {
        return Err(
            "The local host receipt has no instance. Open Tot's host setup to finish installing it.",
        );
    }
    Ok(Some(Receipt {
        origin,
        instance_id: raw.instance_id,
        base,
    }))
}

pub struct Running {
    origin: String,
    owned: Option<Supervisor>,
}
impl Running {
    pub fn origin(&self) -> &str {
        &self.origin
    }
    /// Stops services this window supervised. A host supervised elsewhere keeps running.
    pub fn finish(self) {
        if let Some(supervisor) = self.owned {
            supervisor.close(&["tot-local.service", "tot-chat.service"]);
        }
    }
}

enum Identity {
    Matches,
    Other,
    Unreachable,
}
fn identity(client: &Client, origin: &str, instance: &str) -> Identity {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct View {
        instance_id: String,
    }
    let response = client
        .get(format!("{origin}/api/machines?identity=1"))
        .header("origin", origin)
        .header("accept", "application/json")
        .send();
    match response {
        Ok(response) if response.status().is_success() => match response.json::<View>() {
            Ok(view) if view.instance_id == instance => Identity::Matches,
            _ => Identity::Other,
        },
        Ok(_) => Identity::Other,
        Err(_) => Identity::Unreachable,
    }
}

/// Starts or reuses the installed host and confirms it is the pinned instance.
pub fn ensure_running(instance: &str) -> Result<Running, String> {
    const CHANGED: &str = "This computer's Tot host instance changed. Its services and data were preserved. Run tot-rune --host to select the current host.";
    let receipt = receipt()?
        .ok_or("The Tot host on this computer is no longer installed. Its data was preserved.")?;
    if receipt.instance_id != instance {
        return Err(CHANGED.into());
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    // A host already supervised by a Tot app keeps that owner. Without one, this window supervises
    // the installed spec, which also stops a host a closed or crashed window left behind, exactly as
    // the app does when it starts.
    let directory = receipt.base.join("supervisor");
    let owned = match supervisor::request(&directory, "start", "tot-local.service") {
        Ok(()) => None,
        Err(supervisor::RequestError::Refused(error)) => return Err(error),
        Err(supervisor::RequestError::NotRunning) => {
            if !directory.join("tot-local.service.json").is_file() {
                // A host still on its legacy system service runs without a Tot app.
                return match identity(&client, &receipt.origin, instance) {
                    Identity::Matches => Ok(Running { origin: receipt.origin, owned: None }),
                    Identity::Other => Err(CHANGED.into()),
                    Identity::Unreachable => Err("This host still runs as a system service and is stopped. Open Tot's host setup once to move it under the app; its data is preserved.".into()),
                };
            }
            let supervisor = Supervisor::listen(directory)?;
            if let Err(error) = supervisor.start("tot-local.service") {
                supervisor.close(&["tot-local.service", "tot-chat.service"]);
                return Err(error);
            }
            Some(supervisor)
        }
    };
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        match identity(&client, &receipt.origin, instance) {
            Identity::Matches => {
                return Ok(Running {
                    origin: receipt.origin,
                    owned,
                });
            }
            Identity::Other => {
                if let Some(supervisor) = owned {
                    supervisor.close(&["tot-local.service", "tot-chat.service"]);
                }
                return Err(CHANGED.into());
            }
            Identity::Unreachable if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(250))
            }
            Identity::Unreachable => {
                if let Some(supervisor) = owned {
                    supervisor.close(&["tot-local.service", "tot-chat.service"]);
                }
                return Err("The Tot host on this computer did not start. See tot-local.service.log in its supervisor folder.".into());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_loopback_receipt_origins() {
        assert_eq!(
            loopback_origin("http://127.0.0.1:4317").as_deref(),
            Some("http://127.0.0.1:4317")
        );
        assert!(loopback_origin("http://127.0.0.1").is_none());
        assert!(loopback_origin("http://localhost:4317").is_none());
        assert!(loopback_origin("https://127.0.0.1:4317").is_none());
        assert!(loopback_origin("http://127.0.0.1:4317/api").is_none());
        assert!(loopback_origin("http://user@127.0.0.1:4317").is_none());
    }
}
