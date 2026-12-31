//! Host workbench and simulator HTTP client for the native Rune Work area.
//!
//! Uses the exact same origin, bearer-token, and `x-tot-instance` validation as `host::Host`
//! and `desktop_surfaces::DesktopClient` without modifying `host.rs`.

use reqwest::{
    Url,
    blocking::{Client, RequestBuilder},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use std::{io::Read, sync::OnceLock, time::Duration};

#[cfg(test)]
pub(crate) mod project_fixture;

pub(crate) struct WorkAreaReadError {
    pub message: String,
    pub transient: bool,
}

#[derive(Clone)]
pub struct WorkAreaClient {
    origin: Url,
    request_origin: String,
    client: Client,
    instance: String,
    token: String,
}

impl WorkAreaClient {
    pub fn unconfigured() -> Self {
        let origin = Url::parse("http://127.0.0.1:9/").expect("valid fallback url");
        let client = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .expect("valid reqwest client");
        Self {
            request_origin: origin.origin().ascii_serialization(),
            origin,
            client,
            instance: String::new(),
            token: String::new(),
        }
    }

    pub fn new(
        endpoint: &str,
        instance_id: &str,
        access_token: &str,
        paired_origin: Option<&str>,
    ) -> Result<Self, String> {
        let origin = Url::parse(endpoint).map_err(|_| "Invalid Tot host address.")?;
        let local = ["localhost", "127.0.0.1", "[::1]"].contains(&origin.host_str().unwrap_or(""));
        if !(origin.scheme() == "https"
            || (origin.scheme() == "http" && local && access_token.is_empty()))
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || (!access_token.is_empty() && instance_id.is_empty())
        {
            return Err("Choose a paired HTTPS host or a local Tot service.".into());
        }
        let request_origin = match paired_origin {
            Some(value) => {
                let approved = Url::parse(value).map_err(|_| "Invalid paired origin.")?;
                if approved.scheme() != "https"
                    || approved.host().is_none()
                    || approved.path() != "/"
                    || approved.query().is_some()
                    || approved.fragment().is_some()
                    || !approved.username().is_empty()
                    || approved.password().is_some()
                {
                    return Err("Invalid paired origin.".into());
                }
                approved.origin().ascii_serialization()
            }
            None => origin.origin().ascii_serialization(),
        };
        let client = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            origin,
            request_origin,
            client,
            instance: instance_id.to_owned(),
            token: access_token.to_owned(),
        })
    }

    fn url(&self, path: &str, query: &[(&str, &str)]) -> Result<Url, String> {
        let mut url = self
            .origin
            .join(path)
            .map_err(|_| "Invalid Tot workbench route.")?;
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in query {
                pairs.append_pair(k, v);
            }
        }
        Ok(url)
    }

    fn response(&self, request: RequestBuilder) -> Result<reqwest::blocking::Response, String> {
        self.checked_response(request, None).map_err(|error| error.message)
    }

    fn checked_response(&self, request: RequestBuilder, etag: Option<&str>) -> Result<reqwest::blocking::Response, WorkAreaReadError> {
        let mut request = request.header("origin", &self.request_origin);
        if let Some(tag) = etag {
            request = request.header(reqwest::header::IF_NONE_MATCH, tag);
        }
        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if !self.instance.is_empty() {
            request = request.header("x-tot-instance", &self.instance);
        }
        let response = request
            .send()
            .map_err(|_| WorkAreaReadError { message: "Could not reach the Tot host.".into(), transient: true })?;
        let unchanged = response.status() == reqwest::StatusCode::NOT_MODIFIED
            && etag.is_some_and(|tag| response.headers().get(reqwest::header::ETAG).is_some_and(|value| value == tag));
        if !response.status().is_success() && !unchanged {
            let status = response.status();
            let detail = response
                .json::<Value>()
                .ok()
                .and_then(|v| v.get("error")?.as_str().map(str::trim).map(str::to_owned))
                .filter(|msg| !msg.is_empty())
                .map(|msg| {
                    if msg.chars().count() > 360 {
                        let truncated: String = msg.chars().take(359).collect();
                        format!("{truncated}…")
                    } else {
                        msg
                    }
                });
            return Err(WorkAreaReadError {
                message: detail.unwrap_or_else(|| format!("The host returned {status}.")),
                transient: matches!(status.as_u16(), 408 | 429 | 500 | 502 | 504),
            });
        }
        if !self.instance.is_empty()
            && response
                .headers()
                .get("x-tot-instance")
                .and_then(|s| s.to_str().ok())
                != Some(&self.instance)
        {
            return Err(WorkAreaReadError { message: "The host identity changed. Reconnect to Tot.".into(), transient: false });
        }
        Ok(response)
    }

    fn get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, String> {
        let url = self.url(path, query)?;
        let response = self.response(self.client.get(url).header("accept", "application/json"))?;
        response
            .json()
            .map_err(|_| "The host returned an unreadable workbench response.".into())
    }

    pub(crate) fn same_connection(&self, other: &Self) -> bool {
        self.origin == other.origin
            && self.request_origin == other.request_origin
            && self.instance == other.instance
            && self.token == other.token
    }

    /// Read protected HTML through the paired connection. Never give a WebView the
    /// host credentials or hand it an unauthenticated URL to this endpoint.
    pub(crate) fn artifact_document(&self, id: &str) -> Result<String, String> {
        let url = self.url("/api/artifact", &[("id", id)])?;
        let response = self.response(self.client.get(url).header("accept", "text/html"))?;
        let mime = content_type(&response);
        if !mime.eq_ignore_ascii_case("text/html") {
            return Err("The Tot host did not return an HTML artifact.".into());
        }
        let bytes = read_limited(response, 12 * 1024 * 1024)
            .ok_or("The artifact could not be read or is too large to open.")?;
        String::from_utf8(bytes).map_err(|_| "The Tot host returned unreadable HTML.".into())
    }

    pub fn capabilities(&self) -> Result<WorkbenchCapabilities, String> {
        self.get_json("/api/workbench/capabilities", &[])
    }

    pub fn projects(&self) -> Result<ProjectsResponse, String> {
        self.get_json("/api/projects", &[])
    }

    pub fn targets(&self, project_id: &str) -> Result<TargetsResponse, String> {
        self.get_json("/api/workbench/targets", &[("projectId", project_id)])
    }

    pub(crate) fn search_project(&self, query: &CodeQuery, windows: usize) -> Result<SearchPage, String> {
        let flag = |enabled| if enabled { "1" } else { "0" };
        self.get_json("/api/workbench/files", &[
            ("projectId", &query.project), ("target", &query.target),
            ("view", "search"), ("q", &query.text), ("case", flag(query.case)),
            ("word", flag(query.word)), ("regex", flag(query.regex)), ("cursor", &query.cursor),
            ("windows", &windows.to_string()),
        ])
    }

    pub fn files(
        &self,
        project_id: &str,
        path: &str,
        target: &str,
        filter: &str,
        offset: usize,
        etag: Option<&str>,
    ) -> Result<Option<(FilesResponse, Option<String>)>, String> {
        let mut query = vec![("projectId", project_id), ("path", path)];
        if !target.is_empty() {
            query.push(("target", target));
        }
        let offset = offset.to_string();
        if offset != "0" {
            query.push(("offset", &offset));
        }
        if !filter.is_empty() {
            query.push(("filter", filter));
        }
        self.refresh_json("/api/workbench/files", &query, etag, "folder listing")
    }

    pub fn is_office_viewer(&self, address: &str) -> bool {
        address.contains("/office.html") && Url::parse(address).is_ok_and(|url|
            url.origin() == self.origin.origin() && url.path() == "/office.html")
    }

    pub fn selection_key<'a>(&self, address: &'a str) -> Option<&'a str> {
        let (base, key) = address.split_once("#ask-")?;
        if key.len() != 43 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return None;
        }
        self.is_office_viewer(base).then_some(key)
    }

    pub fn office_selection(&self, key: &str) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Selection { text: String }
        let url = self.url("/api/workbench/office-selection", &[])?;
        let item: Selection = self.response(self.client.post(url).header("x-tot-request", "1")
            .header("x-tot-selection", key))?.json().map_err(|_| "Select that content again.")?;
        Ok(item.text)
    }

    pub fn office(&self, project: &str, path: &str, target: &str) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Ticket { token: String }
        let url = self.url("/api/workbench/office", &[("projectId", project), ("path", path), ("target", target)])?;
        let ticket: Ticket = self.response(self.client.post(url).header("x-tot-request", "1"))?
            .json().map_err(|_| "Invalid document response.")?;
        if ticket.token.len() != 43 || !ticket.token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("Invalid document ticket.".into());
        }
        let mut url = self.origin.clone();
        url.set_path("/office.html");
        url.set_query(Some(if crate::browser_engine::chromium_requested() { "rune" } else { "in-app" }));
        url.set_fragment(Some(&ticket.token));
        Ok(url.to_string())
    }

    pub fn file(&self, project_id: &str, path: &str, target: &str) -> Result<FileResponse, String> {
        self.refresh_file(project_id, path, target, None)?
            .ok_or_else(|| "The host did not return a file.".to_owned())
    }

    pub(crate) fn refresh_file(
        &self, project_id: &str, path: &str, target: &str, etag: Option<&str>,
    ) -> Result<Option<FileResponse>, String> {
        let mut query = vec![("projectId", project_id), ("path", path)];
        if !target.is_empty() {
            query.push(("target", target));
        }
        Ok(self.refresh_json::<FileResponse>("/api/workbench/file", &query, etag, "file preview")?
            .map(|(mut file, tag)| { file.etag = tag; file }))
    }

    pub(crate) fn refresh_json<T: DeserializeOwned>(
        &self, path: &str, query: &[(&str, &str)], etag: Option<&str>, label: &str,
    ) -> Result<Option<(T, Option<String>)>, String> {
        let url = self.url(path, query)?;
        let response = self.checked_response(self.client.get(url).header("accept", "application/json"), etag)
            .map_err(|error| error.message)?;
        if response.status() == reqwest::StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        let tag = response.headers().get(reqwest::header::ETAG)
            .and_then(|s| s.to_str().ok()).filter(|s| s.len() <= 128).map(str::to_owned);
        let value = response.json().map_err(|_| format!("The host returned an unreadable {label}."))?;
        Ok(Some((value, tag)))
    }

    pub fn content_bytes(
        &self,
        project_id: &str,
        path: &str,
        target: &str,
    ) -> Result<Vec<u8>, String> {
        self.content_image(project_id, path, target).map(|(bytes, _)| bytes)
    }

    pub(crate) fn content_image(
        &self,
        project_id: &str,
        path: &str,
        target: &str,
    ) -> Result<(Vec<u8>, String), String> {
        let mut query = vec![("projectId", project_id), ("path", path)];
        if !target.is_empty() {
            query.push(("target", target));
        }
        let url = self.url("/api/workbench/content", &query)?;
        let response = self.response(self.client.get(url))?;
        let mime = content_type(&response).to_owned();
        if !mime.starts_with("image/") {
            return Err("The Tot host did not return an image.".into());
        }
        let bytes = read_limited(response, 12 * 1024 * 1024)
            .ok_or("This image could not be read or is too large to preview.")?;
        Ok((bytes, mime))
    }

    pub fn changes(
        &self,
        project_id: &str,
        target: &str,
        scope: &str,
        path: Option<&str>,
    ) -> Result<ChangesResponse, String> {
        let mut query = vec![("projectId", project_id), ("scope", scope)];
        if !target.is_empty() {
            query.push(("target", target));
        }
        if let Some(p) = path {
            query.push(("path", p));
        }
        self.get_json("/api/workbench/changes", &query)
    }

    pub fn changelogs(&self, project_id: &str, target: &str) -> Result<ChangelogsResponse, String> {
        let mut query = vec![("projectId", project_id)];
        if !target.is_empty() {
            query.push(("target", target));
        }
        self.get_json("/api/workbench/changelogs", &query)
    }

    pub fn servers(&self, project_id: &str) -> Result<ServersResponse, String> {
        self.get_json("/api/workbench/servers", &[("projectId", project_id)])
    }

    /// For the project views in `work_area_project`, which own their routes and payloads.
    pub(crate) fn get_value<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, String> {
        self.get_json(path, query)
    }

    pub(crate) fn read_pull_requests<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, WorkAreaReadError> {
        let url = self.url(path, query).map_err(|message| WorkAreaReadError { message, transient: false })?;
        self.checked_response(self.client.get(url).header("accept", "application/json"), None)?
            .json()
            .map_err(|_| WorkAreaReadError {
                message: "The host returned an unreadable workbench response.".into(),
                transient: true,
            })
    }

    /// A JSON `POST` with the same origin, credential and host-identity checks as reads.
    pub(crate) fn post_value<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &Value,
    ) -> Result<T, String> {
        let url = self.url(path, &[])?;
        let response = self.response(
            self.client
                .post(url)
                .header("x-tot-request", "1")
                .header("accept", "application/json")
                .json(body),
        )?;
        response
            .json()
            .map_err(|_| "The host returned an unreadable workbench response.".into())
    }

    /// Probes the host's device-hub proxy for simulators, falling back to local macOS `simctl`
    /// when running on a Mac with Xcode installed.
    pub fn simulator_inventory(&self) -> SimulatorInventory {
        if let Ok(inventory) = self.get_value::<Value>("/api/workbench/simulator", &[]) {
            return SimulatorInventory::from_host(inventory);
        }
        if let Ok(url) = self.url("/api/device-hub/api/devices", &[])
            && let Ok(resp) =
                self.response(self.client.get(url).header("accept", "application/json"))
            && let Ok(value) = resp.json::<Value>()
        {
            let devices = parse_device_hub_devices(&value);
            return SimulatorInventory {
                source: SimulatorSource::DeviceHub,
                devices,
                notice: None,
                native: None,
            };
        }
        #[cfg(target_os = "macos")]
        {
            if self.token.is_empty()
                && let Some(devices) = list_local_macos_simulators()
            {
                return SimulatorInventory {
                    source: SimulatorSource::LocalMacOs,
                    devices,
                    notice: None,
                    native: None,
                };
            }
        }
        SimulatorInventory {
            source: SimulatorSource::Unsupported,
            devices: vec![],
            notice: Some(
                "Simulators require macOS with Xcode or a Tot host with a connected Mac device host."
                    .into(),
            ),
            native: None,
        }
    }

    pub(crate) fn simulator_command<T: DeserializeOwned>(
        &self,
        body: &Value,
        timeout: Duration,
    ) -> Result<T, String> {
        let url = self.url("/api/workbench/simulator", &[])?;
        self.response(
            self.client
                .post(url)
                .timeout(timeout)
                .header("x-tot-request", "1")
                .header("accept", "application/json")
                .json(body),
        )?
        .json()
        .map_err(|_| "The host returned an unreadable simulator response.".into())
    }

    pub(crate) fn simulator_media(
        &self,
        session_id: &str,
        kind: &str,
    ) -> Result<reqwest::blocking::Response, String> {
        let url = self.url(
            "/api/workbench/simulator/media",
            &[("sessionId", session_id), ("kind", kind)],
        )?;
        self.response(self.client.get(url))
    }

    pub(crate) fn simulator_frame(&self, session: &str) -> Result<Vec<u8>, String> {
        use std::io::Read;
        const LIMIT: u64 = 16 * 1024 * 1024;
        let mut bytes = Vec::new();
        self.simulator_media(session, "screenshot")?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read the device screenshot.".to_owned())?;
        if bytes.len() as u64 > LIMIT || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("The device returned an invalid or oversized screenshot.".into());
        }
        Ok(bytes)
    }

    pub fn simulator_screenshot(
        &self,
        source: SimulatorSource,
        host_id: &str,
        device_id: &str,
    ) -> Result<Vec<u8>, String> {
        match source {
            SimulatorSource::DeviceHub => {
                let url = self.url(
                    "/api/device-hub/vendor/serve-sim/api/screenshot",
                    &[
                        ("hostId", host_id),
                        ("device", device_id),
                        ("format", "png"),
                    ],
                )?;
                let response = self.response(self.client.post(url))?;
                let bytes = response
                    .bytes()
                    .map_err(|_| "Could not read simulator screenshot.")?;
                Ok(bytes.to_vec())
            }
            SimulatorSource::LocalMacOs => {
                #[cfg(target_os = "macos")]
                {
                    return capture_local_macos_screenshot(device_id);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = (host_id, device_id);
                    Err("Local Xcode simulator is only available on macOS.".into())
                }
            }
            SimulatorSource::Unsupported => {
                Err("No supported simulator host is available on this setup.".into())
            }
        }
    }

    pub fn simulator_action(
        &self,
        source: SimulatorSource,
        device_id: &str,
        action: SimulatorAction,
    ) -> Result<String, String> {
        match source {
            SimulatorSource::LocalMacOs => {
                #[cfg(target_os = "macos")]
                {
                    return run_local_macos_simulator_action(device_id, action);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = (device_id, action);
                    Err("Local Xcode simulator actions require macOS.".into())
                }
            }
            SimulatorSource::DeviceHub => {
                let _ = (device_id, action);
                Err("Boot and shutdown for remote device-hub simulators require a WebSocket RPC session; screenshot capture and device inspection are available here.".into())
            }
            SimulatorSource::Unsupported => {
                Err("No supported simulator host is available on this setup.".into())
            }
        }
    }
}

fn content_type(response: &reqwest::blocking::Response) -> &str {
    response.headers().get("content-type")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        .unwrap_or_default()
}

fn read_limited(response: reqwest::blocking::Response, limit: u64) -> Option<Vec<u8>> {
    if response.content_length().is_some_and(|length| length > limit) {
        return None;
    }
    let mut bytes = Vec::new();
    response.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

pub(crate) fn github_avatar_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str()? {
            "avatars.githubusercontent.com" | "private-avatars.githubusercontent.com"
            | "avatars0.githubusercontent.com" | "avatars1.githubusercontent.com"
            | "avatars2.githubusercontent.com" | "avatars3.githubusercontent.com" => true,
            "github.com" => url.path().ends_with(".png") || url.path().starts_with("/identicons/"),
            _ => false,
        }).then_some(url)
}

/// Public GitHub media uses its own client. Never send any Tot headers or trust
/// a host-provided redirect outside GitHub's avatar endpoints.
pub(crate) fn github_avatar_bytes(url: Url) -> Option<Vec<u8>> {
    static HTTP: OnceLock<Option<Client>> = OnceLock::new();
    let http = HTTP.get_or_init(|| {
        Client::builder()
            .referer(false)
            .redirect(Policy::custom(|attempt| {
                if attempt.previous().len() < 4
                    && github_avatar_url(attempt.url().as_str()).is_some()
                {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .timeout(Duration::from_secs(5))
            .build()
            .ok()
    }).as_ref()?;
    let response = http.get(github_avatar_url(url.as_str())?).send().ok()?;
    if !response.status().is_success()
        || !matches!(content_type(&response), "image/png" | "image/jpeg" | "image/webp" | "image/gif")
    {
        return None;
    }
    read_limited(response, 512 * 1024)
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchCapabilities {
    #[serde(default)]
    pub pull_requests: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsResponse {
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub projects: Vec<HostProject>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostProject {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub workspace_root: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetsResponse {
    #[serde(default)]
    pub targets: Vec<WorkspaceTarget>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTarget {
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub base_ref: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesResponse {
    #[serde(default)]
    pub entries: Vec<FileEntry>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub next_offset: Option<usize>,
    #[serde(default)]
    pub total: Option<usize>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CodeQuery {
    pub project: String,
    pub target: String,
    pub text: String,
    pub case: bool,
    pub regex: bool,
    pub word: bool,
    pub cursor: String,
}

#[derive(Deserialize)]
pub(crate) struct SearchPage {
    pub matches: Vec<SearchLine>,
    pub cursor: String,
    pub scanned: usize,
    pub total: usize,
    pub skipped: usize,
    /// Windows this response consumed. Older hosts scan one and omit it.
    #[serde(default)]
    pub windows: usize,
    /// Cursor of the last window scanned, when the host scanned several.
    #[serde(default)]
    pub position: String,
}

#[derive(Clone, Deserialize)]
pub(crate) struct SearchLine {
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileResponse {
    #[serde(skip)]
    pub(crate) etag: Option<String>,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub line_count: Option<usize>,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub revision: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesResponse {
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub base_ref: Option<String>,
    #[serde(default)]
    pub files: Vec<ChangeFile>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub diff: Option<String>,
    #[serde(default)]
    pub binary: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFile {
    pub path: String,
    pub status: String,
    #[serde(default)]
    pub previous_path: Option<String>,
    #[serde(default)]
    pub additions: Option<u64>,
    #[serde(default)]
    pub deletions: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogsResponse {
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServersResponse {
    #[serde(default)]
    pub servers: Vec<LocalPreview>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalPreview {
    pub url: String,
    pub port: u16,
    pub title: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SimulatorSource {
    DeviceHub,
    LocalMacOs,
    #[default]
    Unsupported,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SimulatorAction {
    Boot,
    Shutdown,
    OpenApp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SimulatorDevice {
    pub id: String,
    pub host_id: String,
    pub name: String,
    pub runtime: String,
    pub state: String,
}

#[derive(Clone, Debug, Default)]
pub struct SimulatorInventory {
    pub source: SimulatorSource,
    pub devices: Vec<SimulatorDevice>,
    pub notice: Option<String>,
    pub native: Option<SimulatorHostState>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorHostState {
    #[serde(default)]
    pub host_status: String,
    #[serde(default)]
    pub can_control: bool,
    #[serde(default)]
    pub agent_access_enabled: bool,
    #[serde(default)]
    pub hosts: Vec<SimulatorHost>,
    #[serde(default)]
    pub ios_runtime_setup: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    pub host_status_detail: Option<String>,
    /// Per-Mac hub status. A Linux host never starts its own hub, so readiness also counts these.
    #[serde(default)]
    pub host_statuses: std::collections::HashMap<String, SimulatorHostStatus>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct SimulatorHostStatus {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorHost {
    pub id: String,
    pub label: String,
    /// `local` for the Tot host's own machine, `ssh` for a connected Mac.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub platforms: Vec<SimulatorPlatform>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SimulatorPlatform {
    pub platform: String,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

impl SimulatorHost {
    /// Whether this machine reported a usable Xcode iOS Simulator. Older hosts omit platforms.
    pub fn ios(&self) -> Option<&SimulatorPlatform> {
        self.platforms.iter().find(|platform| platform.platform == "ios")
    }
}

impl SimulatorInventory {
    pub(crate) fn from_host(inventory: Value) -> Self {
        let devices = parse_device_hub_devices(&inventory);
        let notice = inventory
            .get("hostStatusDetail")
            .and_then(Value::as_str)
            .map(str::to_owned);
        Self {
            source: SimulatorSource::DeviceHub,
            devices,
            notice,
            native: serde_json::from_value(inventory).ok(),
        }
    }
}

pub(crate) fn parse_device_hub_devices(value: &Value) -> Vec<SimulatorDevice> {
    let list = value
        .as_array()
        .or_else(|| value.get("devices").and_then(Value::as_array));
    let Some(items) = list else {
        return vec![];
    };
    items
        .iter()
        .filter_map(|item| {
            let platform = item
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("ios");
            let physical = item
                .get("physical")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !matches!(platform, "ios" | "android") || physical
                || (platform == "android" && item.get("physical") != Some(&Value::Bool(false)))
            {
                return None;
            }
            let id = item
                .get("id")
                .or_else(|| item.get("udid"))
                .and_then(Value::as_str)?
                .to_owned();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_owned();
            let host_id = item
                .get("hostId")
                .and_then(Value::as_str)
                .unwrap_or("local")
                .to_owned();
            let runtime = item
                .get("osVersion")
                .or_else(|| item.get("version"))
                .or_else(|| item.get("runtime"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let runtime = if platform == "android" && !runtime.starts_with("Android") {
                format!("Android {runtime}").trim_end().to_owned()
            } else if runtime.is_empty() {
                "iOS".to_owned()
            } else {
                runtime.to_owned()
            };
            let state = item
                .get("state")
                .and_then(Value::as_str)
                .or_else(|| {
                    item.get("booted")
                        .and_then(Value::as_bool)
                        .map(|b| if b { "Booted" } else { "Shutdown" })
                })
                .unwrap_or("Available")
                .to_owned();
            Some(SimulatorDevice {
                id,
                host_id,
                name,
                runtime,
                state,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn list_local_macos_simulators() -> Option<Vec<SimulatorDevice>> {
    let output = std::process::Command::new("xcrun")
        .args(["simctl", "list", "devices", "available", "--json"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let parsed: Value = serde_json::from_slice(&output.stdout).ok()?;
    let runtimes = parsed.get("devices")?.as_object()?;
    let mut devices = Vec::new();
    for (runtime_key, list) in runtimes {
        if !runtime_key.contains("iOS") {
            continue;
        }
        let runtime = runtime_key
            .rsplit('.')
            .next()
            .unwrap_or(runtime_key)
            .replace('-', " ");
        if let Some(arr) = list.as_array() {
            for d in arr {
                let is_avail = d
                    .get("isAvailable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                if !is_avail {
                    continue;
                }
                if let (Some(udid), Some(name)) = (
                    d.get("udid").and_then(Value::as_str),
                    d.get("name").and_then(Value::as_str),
                ) {
                    let state = d
                        .get("state")
                        .and_then(Value::as_str)
                        .unwrap_or("Shutdown")
                        .to_owned();
                    devices.push(SimulatorDevice {
                        id: udid.to_owned(),
                        host_id: "local".into(),
                        name: name.to_owned(),
                        runtime: runtime.clone(),
                        state,
                    });
                }
            }
        }
    }
    devices.sort_by(|a, b| {
        (b.state == "Booted")
            .cmp(&(a.state == "Booted"))
            .then_with(|| a.name.cmp(&b.name))
    });
    Some(devices)
}

#[cfg(target_os = "macos")]
fn run_local_macos_simulator_action(
    device_id: &str,
    action: SimulatorAction,
) -> Result<String, String> {
    match action {
        SimulatorAction::Boot => {
            let status = std::process::Command::new("xcrun")
                .args(["simctl", "boot", device_id])
                .status()
                .map_err(|_| "Could not invoke xcrun simctl.")?;
            if status.success() {
                Ok("Simulator booted.".into())
            } else {
                Err("Could not boot the selected simulator.".into())
            }
        }
        SimulatorAction::Shutdown => {
            let status = std::process::Command::new("xcrun")
                .args(["simctl", "shutdown", device_id])
                .status()
                .map_err(|_| "Could not invoke xcrun simctl.")?;
            if status.success() {
                Ok("Simulator shut down.".into())
            } else {
                Err("Could not shut down the selected simulator.".into())
            }
        }
        SimulatorAction::OpenApp => {
            let status = std::process::Command::new("open")
                .args(["-a", "Simulator"])
                .status()
                .map_err(|_| "Could not open Simulator.app.")?;
            if status.success() {
                Ok("Opened Simulator.app.".into())
            } else {
                Err("Could not launch Simulator.app.".into())
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn capture_local_macos_screenshot(device_id: &str) -> Result<Vec<u8>, String> {
    let tmp = std::env::temp_dir().join(format!("tot-sim-{}.png", uuid::Uuid::new_v4()));
    let status = std::process::Command::new("xcrun")
        .args(["simctl", "io", device_id, "screenshot", "--type=png"])
        .arg(&tmp)
        .status()
        .map_err(|_| "Could not invoke xcrun simctl.")?;
    let result = if status.success() {
        std::fs::read(&tmp).map_err(|_| "Could not read simulator screenshot.".into())
    } else {
        Err("Could not capture a screenshot from the selected simulator.".into())
    };
    let _ = std::fs::remove_file(&tmp);
    result
}

pub(crate) fn office_file(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "docx" | "xlsx" | "pptx"))
}
