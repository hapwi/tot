//! Standalone HTTP client and scope checks for Rune Settings and Usage surfaces.
//!
//! Mirrors `src/pairing.ts` and `deviceControls` / `hostControls` in `src/server.ts`.

use super::models::*;
use reqwest::{
    Url,
    blocking::{Client, RequestBuilder},
    redirect::Policy,
};
use serde_json::{Value, json};
use std::time::Duration;

pub const FULL_CONTROL_SCOPES: &[&str] = &[
    "read",
    "chat:write",
    "settings:write",
    "agents:operate",
    "approvals:answer",
    "t3:connect",
    "work:manage",
];

/// Scope capabilities derived from the paired connection, mirroring `src/pairing.ts` and
/// `deviceControls` / `hostControls` in `src/server.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccessScopes {
    pub can_read: bool,
    pub can_chat: bool,
    pub can_write_settings: bool,
    pub can_operate: bool,
    pub can_t3_connect: bool,
    pub can_manage_limits: bool,
    pub can_control_browser: bool,
    pub can_manage_work: bool,
    pub can_host_control: bool,
}

impl AccessScopes {
    pub fn from_connection(scopes: Option<&[String]>, has_token: bool) -> Self {
        match scopes {
            None => Self {
                can_read: true,
                can_chat: true,
                can_write_settings: !has_token,
                can_operate: !has_token,
                can_t3_connect: !has_token,
                can_manage_limits: !has_token,
                can_control_browser: !has_token,
                can_manage_work: !has_token,
                can_host_control: !has_token,
            },
            Some(list) => {
                let has = |scope: &str| list.iter().any(|s| s == scope);
                let full_control = FULL_CONTROL_SCOPES.iter().all(|scope| has(scope));
                Self {
                    can_read: has("read"),
                    can_chat: has("chat:write"),
                    can_write_settings: has("settings:write"),
                    can_operate: has("agents:operate"),
                    can_t3_connect: has("t3:connect"),
                    can_manage_limits: full_control,
                    can_control_browser: full_control,
                    can_manage_work: has("work:manage"),
                    can_host_control: full_control,
                }
            }
        }
    }
}

/// Standalone HTTP client for Settings and Usage endpoints, reusing the exact origin, bearer,
/// and host-identity checks as `host::Host` without modifying `host.rs`.
#[derive(Clone)]
pub struct DesktopClient {
    origin: Url,
    request_origin: String,
    client: Client,
    instance: String,
    token: String,
    scopes: AccessScopes,
}

impl DesktopClient {
    pub fn new(
        endpoint: &str,
        instance_id: &str,
        access_token: &str,
        paired_origin: Option<&str>,
        scopes: Option<&[String]>,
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
                let authority = value.strip_prefix("https://").and_then(|part| {
                    let host = part.strip_suffix('/').unwrap_or(part);
                    (!host.is_empty()
                        && !host.contains(['/', '@', '?', '#', '\\'])
                        && !host.chars().any(char::is_whitespace))
                    .then_some(host)
                });
                if authority.is_none()
                    || approved.scheme() != "https"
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
            .pool_idle_timeout(Duration::from_secs(20))
            .tcp_keepalive(Duration::from_secs(10))
            .timeout(Duration::from_secs(15));
        let client = if local { client.no_proxy() } else { client }
            .build().map_err(|e| e.to_string())?;
        Ok(Self {
            origin,
            request_origin,
            client,
            instance: instance_id.to_owned(),
            token: access_token.to_owned(),
            scopes: AccessScopes::from_connection(scopes, !access_token.is_empty()),
        })
    }

    pub fn scopes(&self) -> AccessScopes {
        self.scopes
    }

    pub(super) fn origin_str(&self) -> String {
        self.origin.origin().ascii_serialization()
    }

    pub(super) fn is_loopback(&self) -> bool {
        self.origin.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
        })
    }

    pub(super) fn instance_id(&self) -> &str {
        &self.instance
    }

    fn execute<T: serde::de::DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, String> {
        self.execute_json(request, false)
    }

    fn execute_json<T: serde::de::DeserializeOwned>(&self, request: RequestBuilder, gzip: bool) -> Result<T, String> {
        let mut request = request
            .header("accept", "application/json")
            .header("origin", &self.request_origin);
        if gzip {
            request = request.header(reqwest::header::ACCEPT_ENCODING, "gzip");
        }
        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if !self.instance.is_empty() {
            request = request.header("x-tot-instance", &self.instance);
        }
        let response = request
            .send()
            .map_err(|_| "Could not reach the Tot host.")?;
        if !response.status().is_success() {
            let status = response.status();
            let detail = Self::response_json::<Value>(response, gzip)
                .ok()
                .and_then(|v| {
                    v.get("error")?
                        .as_str()
                        .map(str::trim)
                        .map(str::to_owned)
                })
                .filter(|msg| !msg.is_empty());
            return Err(detail.unwrap_or_else(|| format!("The host returned {status}.")));
        }
        if !self.instance.is_empty()
            && response
                .headers()
                .get("x-tot-instance")
                .and_then(|s| s.to_str().ok())
                != Some(&self.instance)
        {
            return Err("The host identity changed. Reconnect to Tot.".into());
        }
        Self::response_json(response, gzip)
            .map_err(|_| "The host returned an unreadable response.".into())
    }

    fn response_json<T: serde::de::DeserializeOwned>(
        response: reqwest::blocking::Response, gzip: bool,
    ) -> Result<T, ()> {
        use std::io::Read;
        if gzip && response.headers().get(reqwest::header::CONTENT_ENCODING)
            .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"gzip"))
        {
            const MAX_STATE_BYTES: u64 = 64 * 1024 * 1024;
            let mut bytes = Vec::new();
            flate2::read::MultiGzDecoder::new(response).take(MAX_STATE_BYTES + 1)
                .read_to_end(&mut bytes).map_err(|_| ())?;
            if bytes.len() as u64 > MAX_STATE_BYTES { return Err(()); }
            serde_json::from_slice(&bytes).map_err(|_| ())
        } else {
            response.json().map_err(|_| ())
        }
    }

    fn get_state<T: serde::de::DeserializeOwned>(&self) -> Result<T, String> {
        let request = self.client
            .get(self.origin.join("/api/state").unwrap())
            .query(&[("native", "1"), ("messages", "1")]);
        // Compress only paired state reads; local traffic does not benefit from gzip.
        self.execute_json(request, !self.token.is_empty() && !self.is_loopback())
    }

    pub(super) fn post_json<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        body: &impl serde::Serialize,
    ) -> Result<T, String> {
        let request = self.client.post(self.origin.join(path).unwrap())
            .header("x-tot-request", "1")
            .json(body);
        self.execute(if matches!(path, "/api/providers/antigravity" | "/api/providers/update") {
            request.timeout(Duration::from_secs(300))
        } else if path == "/api/providers/check" {
            request.timeout(Duration::from_secs(120))
        } else if path == "/api/linked-host-updates" {
            request.timeout(Duration::from_secs(60))
        } else if path == "/api/usage/refresh" {
            request.timeout(Duration::from_secs(30))
        } else { request })
    }

    pub(super) fn get_json<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T, String> {
        self.execute(self.client.get(self.origin.join(path).unwrap()))
    }

    // -----------------------------------------------------------------------
    // General, Appearance, Hapstack
    // -----------------------------------------------------------------------

    pub fn fetch_settings(&self) -> Result<HostSettingsSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let state: StateEnvelope = self.get_state()?;
        let owner_name = self
            .get_json::<ProfileNameEnvelope>("/api/profile/name")
            .ok()
            .and_then(|p| p.name);
        Ok(HostSettingsSnapshot {
            preferences: state.preferences.into_host_preferences(),
            owner_name,
            host_version: state.service.and_then(|s| s.version),
            hapstack: state.hapstack,
        })
    }

    pub fn save_preferences(&self, patch: &PreferencesPatch) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Changing host settings requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/preferences", patch)?;
        Ok(())
    }

    pub fn save_owner_name(&self, name: &str) -> Result<Option<String>, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing your name requires settings:write access.".into());
        }
        let trimmed = name.trim();
        if !valid_owner_name(trimmed) {
            return Err("Enter a name of 1 to 80 characters without line breaks.".into());
        }
        let result: ProfileNameEnvelope =
            self.post_json("/api/profile/name", &json!({ "name": trimmed }))?;
        Ok(result.name)
    }

    pub fn check_hapstack_update(&self) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Checking Hapstack updates requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/hapstack/check", &json!({}))?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Usage
    // -----------------------------------------------------------------------

    pub fn fetch_usage_limits(&self) -> Result<UsageLimitsSnapshot, String> {
        if !self.scopes.can_manage_limits {
            return Err("Provider account limits require full control access.".into());
        }
        // A cold read can query several local providers before returning the snapshot.
        self.execute(self.client.get(self.origin.join("/api/usage/limits").unwrap())
            .timeout(Duration::from_secs(30)))
    }

    pub fn refresh_usage_limits(&self, fresh: bool) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing account limits requires full control access.".into());
        }
        let _: Value = self.post_json("/api/usage/refresh", &json!({ "fresh": fresh }))?;
        Ok(())
    }

    pub fn redeem_reset_credit(&self, account: &str, credit_id: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing account limits requires full control access.".into());
        }
        if account.trim().is_empty() || credit_id.trim().is_empty() {
            return Err("Refresh the account before using a reset credit.".into());
        }
        let _: Value = self.post_json(
            "/api/usage/redeem",
            &json!({ "account": account, "creditId": credit_id }),
        )?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Memory
    // -----------------------------------------------------------------------

    pub fn fetch_memory(
        &self,
        view: MemoryViewTab,
        scope: &str,
        query: &str,
        page: usize,
    ) -> Result<MemoryPageResponse, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let page_str = page.to_string();
        self.execute(
            self.client
                .get(self.origin.join("/api/memory/facts").unwrap())
                .query(&[
                    ("view", view.as_wire()),
                    ("scope", scope),
                    ("q", query),
                    ("page", page_str.as_str()),
                ]),
        )
    }

    pub fn mutate_memory(
        &self,
        entry: &MemoryEntry,
        action: &str,
        value: Option<&str>,
    ) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Changing memory requires settings:write access.".into());
        }
        if entry.status == "note" {
            let _: Value = self.post_json(
                "/api/memory/journal/forget",
                &json!({ "id": entry.id }),
            )?;
            return Ok(());
        }
        let mut payload = json!({
            "action": action,
            "projectId": entry.scope,
            "key": entry.key,
            "id": entry.id,
            "date": entry.date,
            "previousValue": entry.value,
            "status": entry.status,
        });
        if let Some(val) = value {
            payload["value"] = Value::String(val.to_owned());
        }
        let _: Value = self.post_json("/api/memory/fact", &payload)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Projects
    // -----------------------------------------------------------------------

    pub fn fetch_projects(&self) -> Result<ProjectsSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        self.get_json("/api/projects")
    }

    pub fn browse_project_folder(&self, path: &str) -> Result<ProjectFolders, String> {
        if !self.scopes.can_manage_limits { return Err("Browsing host folders requires full control.".into()); }
        self.post_json("/api/projects/browse", &json!({ "path": path }))
    }

    pub fn review_project_storage(&self, project_id: &str, preview: bool, paths: &[String]) -> Result<ProjectStorageCleanupResult, String> {
        if !self.scopes.can_manage_limits { return Err("Reviewing storage requires full control.".into()); }
        self.post_json("/api/projects/storage-review", &json!({ "projectId": project_id, "preview": preview, "paths": paths }))
    }

    pub fn group_projects(&self, title: &str, ids: &[String]) -> Result<(), String> {
        if !self.scopes.can_manage_limits { return Err("Grouping repositories requires full control.".into()); }
        let _: Value = self.post_json("/api/projects/group", &json!({"title": title, "projectIds": ids}))?;
        Ok(())
    }

    pub fn add_project(&self, workspace_root: &str, title: Option<&str>) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Adding a project requires full control access.".into());
        }
        let root = workspace_root.trim();
        if root.is_empty() {
            return Err("Enter a project folder path.".into());
        }
        let mut payload = json!({ "workspaceRoot": root });
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            payload["title"] = Value::String(t.to_owned());
        }
        let _: Value = self.post_json("/api/projects/add", &payload)?;
        Ok(())
    }

    pub(crate) fn create_project_workspace(&self, title: &str, request_id: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits { return Err("Creating a project requires full control.".into()); }
        let _: Value = self.post_json("/api/projects/create-workspace", &json!({
            "title": title, "requestId": request_id,
        }))?;
        Ok(())
    }

    pub(crate) fn project_context<T: serde::de::DeserializeOwned>(&self, id: &str, change: Option<Value>) -> Result<T, String> {
        if !self.scopes.can_manage_limits { return Err("Project context requires full control.".into()); }
        let mut request = json!({"projectId": id});
        if let Some(change) = change { request["change"] = change; }
        self.post_json("/api/projects/context", &request)
    }

    /// One group chat action: list, read, create, update, delete, post or stop.
    pub(crate) fn groups<T: serde::de::DeserializeOwned>(&self, body: Value) -> Result<T, String> {
        if !self.scopes.can_chat { return Err("Group chats require access to chat.".into()); }
        self.post_json("/api/groups", &body)
    }

    /// One review queue action: list, read, approve, reject, proof or reopen.
    pub(crate) fn review<T: serde::de::DeserializeOwned>(&self, body: Value) -> Result<T, String> {
        if !self.scopes.can_read { return Err("The review queue requires read access.".into()); }
        self.post_json("/api/review", &body)
    }

    /// A stored proof file's bytes.
    pub(crate) fn review_proof(&self, id: &str) -> Result<Vec<u8>, String> {
        let mut url = self.origin.join("/api/review/proof").unwrap();
        url.query_pairs_mut().append_pair("id", id);
        let mut request = self.client.get(url).header("origin", &self.request_origin).timeout(Duration::from_secs(120));
        if !self.token.is_empty() { request = request.bearer_auth(&self.token); }
        if !self.instance.is_empty() { request = request.header("x-tot-instance", &self.instance); }
        let response = request.send().map_err(|_| "Could not reach the Tot host.")?;
        if !response.status().is_success() {
            let message = response.json::<Value>().ok()
                .and_then(|v| v.get("error")?.as_str().map(str::to_owned));
            return Err(message.unwrap_or_else(|| "The proof file could not be loaded.".into()));
        }
        response.bytes().map(|bytes| bytes.to_vec()).map_err(|_| "The proof file could not be loaded.".into())
    }

    pub fn project_profile(&self, id: &str, change: Option<Value>) -> Result<ProjectProfile, String> {
        if !self.scopes.can_manage_limits { return Err("Project settings require full control.".into()); }
        let mut data = json!({"projectId": id});
        if let Some(change) = change { data["change"] = change; }
        self.post_json("/api/projects/preferences", &data)
    }

    pub fn inspect_project(&self, project_id: &str) -> Result<ProjectInspection, String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing projects requires full control access.".into());
        }
        self.post_json("/api/projects/inspect", &json!({ "projectId": project_id }))
    }

    pub fn delete_project(&self, project_id: &str, confirm_title: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Deleting a project requires full control access.".into());
        }
        let _: Value = self.post_json(
            "/api/projects/delete",
            &json!({ "projectId": project_id, "confirmTitle": confirm_title }),
        )?;
        Ok(())
    }

    pub fn import_projects(&self) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Importing projects requires full control access.".into());
        }
        let _: Value = self.post_json("/api/projects/import", &json!({}))?;
        Ok(())
    }

    pub fn connect_project_import(&self, endpoint: &str) -> Result<Option<String>, String> {
        if !self.scopes.can_manage_limits {
            return Err("Importing projects requires full control access.".into());
        }
        let reply: Value = self.post_json(
            "/api/projects/import/connect",
            &json!({ "endpoint": endpoint.trim() }),
        )?;
        Ok(reply
            .get("url")
            .and_then(Value::as_str)
            .and_then(valid_external_url))
    }

    pub fn disconnect_project_import(&self) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Disconnecting T3 Code requires full control access.".into());
        }
        let _: Value = self.post_json("/api/projects/import/disconnect", &json!({}))?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Personas
    // -----------------------------------------------------------------------

    pub fn fetch_personas(&self) -> Result<PersonasSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        self.get_json("/api/act-as")
    }

    pub fn save_persona(
        &self,
        previous_id: Option<&str>,
        id: &str,
        name: &str,
        description: &str,
        instructions: &str,
    ) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Saving personas requires settings:write access.".into());
        }
        if name.trim().is_empty() || id.trim().is_empty() {
            return Err("Enter a persona name and command.".into());
        }
        let mut payload = json!({
            "action": "save",
            "id": id.trim(),
            "name": name.trim(),
            "description": description.trim(),
            "instructions": instructions,
        });
        if let Some(prev) = previous_id.filter(|s| !s.is_empty()) {
            payload["previousId"] = Value::String(prev.to_owned());
        }
        let _: Value = self.post_json("/api/act-as", &payload)?;
        Ok(())
    }

    pub fn delete_persona(&self, id: &str) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Deleting personas requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/act-as", &json!({ "action": "delete", "id": id }))?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Routines
    // -----------------------------------------------------------------------

    pub fn fetch_routines(&self, force: bool) -> Result<RoutinesSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let path = if force {
            "/api/routines?view=summary&refresh=1"
        } else {
            "/api/routines?view=summary"
        };
        self.get_json(path)
    }

    pub(super) fn rotate_routine_webhook(
        &self, id: &str, kind: RoutineWebhookKind,
    ) -> Result<RoutineWebhookCredentials, ()> {
        if !self.scopes.can_manage_limits || id.is_empty() || id.len() > 160
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(());
        }
        #[derive(serde::Deserialize)]
        struct Created { path: String, secret: String }
        let response: Created = self.post_json("/api/routines/webhook", &json!({
            "id": id, "expectedEvent": kind.event(),
        })).map_err(|_| ())?;
        if response.path != format!("{}{id}", kind.prefix())
            || response.secret.len() != 43
            || !response.secret.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(());
        }
        let endpoint = self.origin.join(&response.path).map_err(|_| ())?;
        Ok(RoutineWebhookCredentials { endpoint: endpoint.to_string(), secret: response.secret })
    }

    pub fn routine_action(&self, id: &str, action: &str) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Managing routines requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/routines", &json!({ "id": id, "action": action }))?;
        Ok(())
    }

    pub fn update_routine(&self, id: &str, title: &str, prompt: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Editing routines requires full control access.".into());
        }
        let _: Value = self.post_json(
            "/api/routines",
            &json!({
                "id": id,
                "action": "update",
                "title": title.trim(),
                "prompt": prompt.trim(),
            }),
        )?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Providers
    // -----------------------------------------------------------------------

    pub fn fetch_providers(&self) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        self.get_json("/api/providers")
    }

    pub(super) fn automatic_provider_check(&self) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_write_settings || !self.is_loopback() {
            return self.fetch_providers();
        }
        self.post_json("/api/providers/check", &json!({ "automatic": true }))
    }

    pub(super) fn setup_antigravity(&self, id: &str, install: bool) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_host_control || !self.is_loopback() || !self.token.is_empty() {
            return Err("Set up Antigravity from the host desktop.".into());
        }
        let action = if install { "install" } else { "sign-in" };
        let reply: Value = self.post_json("/api/providers/antigravity", &json!({
            "instanceId": id, "action": action
        }))?;
        if reply.get("phase").and_then(Value::as_str) != Some("succeeded") {
            return Err("Antigravity setup did not finish. Refresh provider status.".into());
        }
        self.fetch_providers()
    }

    pub fn check_providers(&self) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_write_settings {
            return Err("Checking providers requires settings:write access.".into());
        }
        self.post_json("/api/providers/check", &json!({ "automatic": false }))
    }

    pub fn set_provider_update_checks(&self, enabled: bool) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing provider settings requires settings:write access.".into());
        }
        self.post_json("/api/providers/update-checks", &json!({ "enabled": enabled }))
    }

    pub fn set_provider_enabled(
        &self,
        instance_id: &str,
        enabled: bool,
    ) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing provider settings requires settings:write access.".into());
        }
        self.post_json(
            "/api/providers/settings",
            &json!({ "instanceId": instance_id, "enabled": enabled }),
        )
    }

    pub fn configure_provider(
        &self,
        instance_id: &str,
        display_name: Option<&str>,
        binary_path: Option<&str>,
        home_path: Option<&str>,
        launch_args: Option<&str>,
    ) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing provider settings requires settings:write access.".into());
        }
        if (binary_path.is_some() || home_path.is_some() || launch_args.is_some())
            && !self.scopes.can_host_control
        {
            return Err("Provider paths change only from Tot on the host computer.".into());
        }
        let mut payload = serde_json::Map::new();
        payload.insert("instanceId".into(), Value::String(instance_id.to_owned()));
        if let Some(v) = display_name {
            payload.insert("displayName".into(), Value::String(v.to_owned()));
        }
        if let Some(v) = binary_path {
            payload.insert("binaryPath".into(), Value::String(v.to_owned()));
        }
        if let Some(v) = home_path {
            payload.insert("homePath".into(), Value::String(v.to_owned()));
        }
        if let Some(v) = launch_args {
            payload.insert("launchArgs".into(), Value::String(v.to_owned()));
        }
        self.post_json("/api/providers/settings", &Value::Object(payload))
    }

    pub fn create_provider(
        &self,
        driver: &str,
        instance_id: &str,
        display_name: Option<&str>,
    ) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_host_control || !self.scopes.can_write_settings {
            return Err("Adding providers requires direct host control.".into());
        }
        let driver = driver.trim();
        let instance_id = instance_id.trim();
        if driver.is_empty() || instance_id.is_empty() {
            return Err("Choose a provider type and enter an instance ID.".into());
        }
        let mut payload = json!({
            "driver": driver,
            "instanceId": instance_id,
        });
        if let Some(name) = display_name.map(str::trim).filter(|s| !s.is_empty()) {
            payload["displayName"] = Value::String(name.to_owned());
        }
        self.post_json("/api/providers/create", &payload)
    }

    pub fn fetch_lead_model_state(&self) -> Result<LeadModelSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let state: Value = self.get_state()?;
        Ok(LeadModelSnapshot::from_state_json(&state))
    }

    pub(crate) fn write_project_model(
        &self, id: &str, model: Option<&crate::host::ProjectModel>,
    ) -> Result<Option<crate::host::ProjectModel>, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing a project model requires settings:write access.".into());
        }
        let reply: Value = self.post_json("/api/project-chat/model", &json!({ "id": id, "model": model }))?;
        let saved = reply.get("model")
            .and_then(|value| serde_json::from_value::<Option<crate::host::ProjectModel>>(value.clone()).ok())
            .filter(|value| value.as_ref() == model).ok_or("The host did not confirm the project model.")?;
        Ok(saved)
    }

    pub fn refresh_chat_catalog(&self) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Refreshing model catalog requires settings:write access.".into());
        }
        // The picker reads discovery.providers. A chat refresh alone leaves the
        // worker snapshot unchanged when a provider finishes starting late.
        let workers = self.get_json::<Value>("/api/runtime/workers");
        let _: Value = self.post_json("/api/chat/catalog", &json!({}))?;
        workers.map(|_| ())
    }

    #[cfg(test)]
    pub fn select_lead_model(
        &self,
        provider_id: &str,
        model_id: &str,
        use_tot_t3: bool,
    ) -> Result<Option<LeadModelSelection>, String> {
        self.write_lead_selection(provider_id, model_id, use_tot_t3, None, None)
    }

    pub(super) fn write_lead_selection(
        &self,
        provider_id: &str,
        model_id: &str,
        use_tot_t3: bool,
        options: Option<serde_json::Map<String, Value>>,
        runtime_mode: Option<&str>,
    ) -> Result<Option<LeadModelSelection>, String> {
        if !self.scopes.can_write_settings {
            return Err("Changing the lead model requires settings:write access.".into());
        }
        if provider_id.trim().is_empty() || model_id.trim().is_empty() {
            return Err("Choose a provider and model.".into());
        }
        let path = if use_tot_t3 {
            "/api/chat/selection"
        } else {
            "/api/selection"
        };
        let mut body = json!({"providerId": provider_id.trim(), "modelId": model_id.trim()});
        if let Some(options) = options {
            body["options"] = Value::Object(options);
        }
        if let Some(mode) = runtime_mode {
            body["runtimeMode"] = Value::String(mode.to_owned());
        }
        let reply: Value = self.post_json(path, &body)?;
        Ok(serde_json::from_value::<LeadModelSelection>(reply).ok()
            .filter(|s| s.provider_id == provider_id && s.model_id == model_id))
    }

    pub fn update_provider(
        &self,
        instance_id: &str,
        version: &str,
    ) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_t3_connect {
            return Err("Updating providers requires t3:connect access.".into());
        }
        self.post_json(
            "/api/providers/update",
            &json!({ "instanceId": instance_id, "version": version }),
        )
    }

    pub fn remove_provider(&self, instance_id: &str) -> Result<ProvidersSnapshot, String> {
        if !self.scopes.can_host_control {
            return Err("Removing providers requires direct host control.".into());
        }
        self.post_json("/api/providers/remove", &json!({ "instanceId": instance_id }))
    }

    // -----------------------------------------------------------------------
    // Apps & connections
    // -----------------------------------------------------------------------

    pub fn fetch_provider_plugins(&self, instance_id: &str) -> Result<PluginManagerView, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        self.execute(
            self.client
                .get(self.origin.join("/api/provider-plugins").unwrap())
                .query(&[("instanceId", instance_id)]),
        )
    }

    pub fn run_provider_plugin_action(
        &self,
        instance_id: &str,
        kind: &str,
        action: &str,
        id: &str,
        profile_key: &str,
    ) -> Result<Value, String> {
        if !self.scopes.can_write_settings {
            return Err("Managing provider apps requires settings:write access.".into());
        }
        self.post_json(
            "/api/provider-plugins/action",
            &json!({
                "instanceId": instance_id,
                "kind": kind,
                "action": action,
                "id": id,
                "scope": "user",
                "profileKey": profile_key,
            }),
        )
    }

    pub fn fetch_app_connections(&self) -> Result<AppConnectionsView, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        self.get_json("/api/app-connections")
    }

    pub fn create_app_connection(&self, name: &str, url: &str, local: bool) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Adding connections requires settings:write access.".into());
        }
        if name.trim().is_empty() {
            return Err("Enter a service name.".into());
        }
        let config = if local {
            if !self.is_loopback() { return Err("Add local commands from the host desktop.".into()); }
            let command = super::models::mcp_command(url).ok_or("Enter a command or JSON argument list.")?;
            json!({"name":name.trim(), "command":command})
        } else {
            let url = valid_https_url(url).ok_or("Enter a valid HTTPS MCP address without credentials.")?;
            json!({"name":name.trim(),"url":url})
        };
        let _: Value = self.post_json("/api/app-connections/create", &config)?;
        Ok(())
    }

    pub fn connect_app_connection(&self, id: &str) -> Result<(String, Option<String>), String> {
        if !self.scopes.can_write_settings {
            return Err("Connecting services requires settings:write access.".into());
        }
        let reply: Value = self.post_json("/api/app-connections/connect", &json!({ "id": id }))?;
        let server = reply["connection"]["id"].as_str().unwrap_or(id).to_owned();
        Ok((server, reply.get("authorizationUrl").and_then(Value::as_str).and_then(valid_https_url)))
    }

    pub fn disable_app_connection(&self, id: &str) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Changing connections requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/app-connections/disable", &json!({ "id": id }))?;
        Ok(())
    }

    pub fn disconnect_app_connection(&self, id: &str) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Removing connections requires settings:write access.".into());
        }
        let _: Value = self.post_json("/api/app-connections/disconnect", &json!({ "id": id }))?;
        Ok(())
    }

    pub fn grant_app_connection(
        &self,
        id: &str,
        session: &AppSession,
        allowed: bool,
    ) -> Result<(), String> {
        if !self.scopes.can_write_settings {
            return Err("Changing connection grants requires settings:write access.".into());
        }
        let _: Value = self.post_json(
            "/api/app-connections/grant",
            &json!({
                "id": id,
                "environmentId": session.environment_id,
                "threadId": session.thread_id,
                "providerInstanceId": session.provider_instance_id,
                "allowed": allowed,
            }),
        )?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Host & devices
    // -----------------------------------------------------------------------

    pub fn fetch_machines(&self) -> Result<MachinesSnapshot, String> {
        self.get_json("/api/machines")
    }

    pub fn fetch_host_devices(&self) -> Result<HostDevicesSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let machines = self.fetch_machines().ok();
        let environments = self.get_json::<EnvironmentsSnapshot>("/api/environments").ok();
        let host_links = self.get_json::<HostLinksSnapshot>("/api/host-links").ok();
        if machines.is_none() && environments.is_none() && host_links.is_none() {
            return Err("Could not read host and device status.".into());
        }
        Ok(HostDevicesSnapshot {
            machines,
            environments,
            host_links,
        })
    }

    pub fn revoke_device(&self, device_id: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Revoking devices requires full control access.".into());
        }
        let _: Value = self.post_json("/api/machines/revoke", &json!({ "deviceId": device_id }))?;
        Ok(())
    }

    pub fn cancel_invitation(&self, code: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Cancelling pairing codes requires full control access.".into());
        }
        let _: Value = self.post_json("/api/machines/revoke", &json!({ "code": code }))?;
        Ok(())
    }

    pub fn create_device_pairing(
        &self,
        origin: &str,
        label: &str,
        access: PairingAccessLevel,
        previous_code: Option<&str>,
    ) -> Result<PairingCodePayload, String> {
        if !self.scopes.can_manage_limits {
            return Err("Pair and manage devices from a Tot client with full control access.".into());
        }
        let label = label.trim();
        if label.is_empty() || label.chars().count() > 64 {
            return Err("Enter a device name of 1 to 64 characters.".into());
        }
        let valid_origin = valid_https_url(origin)
            .ok_or_else(|| "Pairing requires a valid HTTPS Tailscale address.".to_owned())?;
        if let Some(prev) = previous_code.filter(|s| !s.is_empty()) {
            let _ = self.post_json::<Value>("/api/machines/revoke", &json!({ "code": prev }));
        }
        self.post_json(
            "/api/machines/invite",
            &json!({
                "origin": valid_origin,
                "label": label,
                "access": access.as_wire(),
            }),
        )
    }

    pub fn configure_private_network(
        &self,
        enabled: bool,
        mode: NetworkMode,
        port: u16,
        hostname: Option<&str>,
    ) -> Result<(), String> {
        if !self.scopes.can_host_control {
            return Err("Configure Tailscale from Tot on its host computer.".into());
        }
        let mut payload = json!({
            "enabled": enabled,
            "mode": mode.as_wire(),
            "port": port,
        });
        match mode {
            NetworkMode::Embedded => {
                if port != 443 {
                    return Err(
                        "Use port 443 and a device name with 1–63 lowercase letters, numbers or hyphens."
                            .into(),
                    );
                }
                if let Some(name) = hostname.map(str::trim).filter(|s| !s.is_empty()) {
                    if !valid_tailnet_hostname(name) {
                        return Err(
                            "Use port 443 and a device name with 1–63 lowercase letters, numbers or hyphens."
                                .into(),
                        );
                    }
                    payload["hostname"] = Value::String(name.to_owned());
                }
            }
            NetworkMode::System => {
                if port == 0 {
                    return Err("Enter an HTTPS port between 1 and 65535.".into());
                }
            }
        }
        let _: Value = self.post_json("/api/machines/network", &payload)?;
        Ok(())
    }

    pub fn set_local_environment(&self, enabled: bool) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing worker environments requires full control access.".into());
        }
        let _: Value = self.post_json("/api/environments/local", &json!({ "enabled": enabled }))?;
        Ok(())
    }

    pub fn set_remote_environment_enabled(
        &self,
        slot: &str,
        enabled: bool,
    ) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing worker environments requires full control access.".into());
        }
        let _: Value = self.post_json(
            "/api/environments/enable",
            &json!({ "slot": slot, "enabled": enabled }),
        )?;
        Ok(())
    }

    pub fn remove_remote_environment(&self, slot: &str) -> Result<(), String> {
        if !self.scopes.can_manage_limits {
            return Err("Removing worker environments requires full control access.".into());
        }
        let _: Value = self.post_json("/api/environments/remove", &json!({ "slot": slot }))?;
        Ok(())
    }

    pub fn discover_environments(&self) -> Result<usize, String> {
        if !self.scopes.can_manage_limits {
            return Err("Discovering environments requires full control access.".into());
        }
        let response: Value = self.post_json("/api/environments/discover", &json!({}))?;
        response["failures"].as_array().map(Vec::len)
            .ok_or_else(|| "The host didn’t report which project lists refreshed.".into())
    }

    pub fn connect_host_link(&self, link: &str) -> Result<HostLinksSnapshot, String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing Tot host links requires full control access.".into());
        }
        if link.trim().is_empty() {
            return Err("Paste a Tot pairing link.".into());
        }
        self.post_json("/api/host-links/connect", &json!({ "link": link.trim() }))
    }

    pub fn remove_host_link(&self, id: &str) -> Result<HostLinksSnapshot, String> {
        if !self.scopes.can_manage_limits {
            return Err("Managing Tot host links requires full control access.".into());
        }
        self.post_json("/api/host-links/remove", &json!({ "id": id }))
    }

    // -----------------------------------------------------------------------
    // Updates
    // -----------------------------------------------------------------------

    pub fn fetch_updates(&self) -> Result<UpdatesSnapshot, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let host_update = self.update_status()?;
        let current = host_update.app_version.as_deref()
            .filter(|app| super::self_update::is_newer_version(&host_update.backend_version, app))
            .unwrap_or(&host_update.backend_version);
        let release_check = (!current.is_empty())
            .then(|| self.fetch_desktop_update_check(current, false));
        Ok(UpdatesSnapshot {
            host_update: Some(host_update),
            release_check,
        })
    }

    pub(super) fn fetch_host_update_policy(&self) -> Result<HostUpdatePolicy, String> {
        self.get_json("/api/host-app-update-policy")
    }

    pub fn start_host_update(
        &self,
        instance_id: &str,
        version: &str,
    ) -> Result<HostUpdateView, String> {
        if !self.scopes.can_manage_limits {
            return Err("Updating Tot requires full control access.".into());
        }
        self.post_json(
            "/api/host-app-update",
            &json!({
                "version": version,
                "latest": false,
                "instanceId": instance_id,
            }),
        )
    }

    pub fn fetch_desktop_update_check(
        &self,
        current_version: &str,
        refresh: bool,
    ) -> Result<DesktopReleaseCheck, String> {
        self.execute(self.desktop_update_request(current_version, refresh)?)
    }

    /// The update check behind a What’s new panel: short enough that a restarting host
    /// turns into a retry instead of an endless spinner.
    pub(super) fn fetch_update_notes_check(&self, current_version: &str) -> Result<DesktopReleaseCheck, String> {
        self.execute(self.desktop_update_request(current_version, false)?.timeout(Duration::from_secs(8)))
    }

    fn desktop_update_request(&self, current_version: &str, refresh: bool) -> Result<RequestBuilder, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let mut req = self
            .client
            .get(self.origin.join("/api/desktop-updates").unwrap())
            .header("cache-control", "no-store")
            .query(&[("current", current_version)]);
        if refresh {
            req = req.query(&[("refresh", "1")]);
        }
        Ok(req)
    }

    /// Requests a short-lived direct GitHub release download ticket from the authenticated host.
    /// Uses `Policy::none()` and verifies `x-tot-instance` so host credentials never leak.
    pub fn resolve_desktop_update_ticket(
        &self,
        version: &str,
        asset_name: &str,
    ) -> Result<DownloadTicket, String> {
        if !self.scopes.can_read {
            return Err("Read access is required.".into());
        }
        let path = format!("/api/desktop-updates/v{version}/direct/{asset_name}");
        let url = self
            .origin
            .join(&path)
            .map_err(|_| "Invalid desktop update asset path.".to_owned())?;
        let mut request = self
            .client
            .get(url)
            .header("accept", "application/json")
            .header("cache-control", "no-store")
            .header("origin", &self.request_origin);
        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if !self.instance.is_empty() {
            request = request.header("x-tot-instance", &self.instance);
        }
        let response = request
            .send()
            .map_err(|_| "Could not reach the Tot host.".to_owned())?;
        let status = response.status();
        if status.as_u16() == 404 {
            return Err(
                "Update this Tot host to authorize direct app downloads. No update file was relayed."
                    .into(),
            );
        }
        if status.is_redirection() {
            return Err("The Tot host attempted an unexpected redirect while authorizing the update.".into());
        }
        if !status.is_success() {
            let detail = response
                .json::<Value>()
                .ok()
                .and_then(|v| {
                    v.get("error")?
                        .as_str()
                        .map(str::trim)
                        .map(str::to_owned)
                })
                .filter(|msg| !msg.is_empty());
            return Err(detail.unwrap_or_else(|| {
                "The Tot host could not authorize this direct release download.".into()
            }));
        }
        if !self.instance.is_empty()
            && response
                .headers()
                .get("x-tot-instance")
                .and_then(|s| s.to_str().ok())
                != Some(&self.instance)
        {
            return Err("The host identity changed. Reconnect to Tot.".into());
        }
        let is_json = response
            .headers()
            .get("content-type")
            .and_then(|s| s.to_str().ok())
            .is_some_and(|ct| ct.contains("application/json"));
        if !is_json {
            return Err("The Tot host could not authorize this direct release download.".into());
        }
        let body = response
            .text()
            .map_err(|_| "The host returned an unreadable download ticket.".to_owned())?;
        if body.len() > 16_000 {
            return Err("The release download ticket is too large.".into());
        }
        serde_json::from_str(&body)
            .map_err(|_| "The host returned an unreadable download ticket.".to_owned())
    }

    pub fn set_host_update_policy(
        &self,
        instance_id: &str,
        enabled: bool,
    ) -> Result<HostUpdatePolicy, String> {
        if !self.scopes.can_manage_limits {
            return Err("Changing update recovery requires full control access.".into());
        }
        self.post_json(
            "/api/host-app-update-policy",
            &json!({
                "instanceId": instance_id,
                "enabled": enabled,
            }),
        )
    }
}

#[test]
fn paired_settings_and_model_state_negotiate_gzip_without_changing_identity_checks() {
    use flate2::{Compression, write::GzEncoder};
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener};

    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let address = listener.local_addr().unwrap();
    let mut client = DesktopClient::new(
        &format!("https://tot.fixture.invalid:{}", address.port()),
        "fixture-instance", "fixture-token", None, Some(&["read".to_owned()]),
    ).unwrap();
    // Exercise the paired HTTP wire path over a disposable loopback socket without test TLS.
    client.origin.set_scheme("http").unwrap();
    client.client = Client::builder().redirect(Policy::none()).no_proxy()
        .resolve("tot.fixture.invalid", address).timeout(Duration::from_secs(2)).build().unwrap();
    let pack = |raw: &[u8]| {
        let mut bytes = GzEncoder::new(Vec::new(), Compression::default());
        bytes.write_all(raw).unwrap();
        bytes.finish().unwrap()
    };
    let fixture = std::thread::spawn(move || {
        let state = "/api/state?native=1&messages=1";
        let plain = br#"{"coordinator":{"backend":"tot-t3"},"preferences":{"theme":"dark"}}"#;
        let gzip_state = pack(plain);
        for (path, code, encoding, instance, body) in [
            (state, "200 OK", Some("Gzip"), "fixture-instance", gzip_state.clone()),
            ("/api/profile/name", "200 OK", None, "fixture-instance", br#"{"name":"Fixture Owner"}"#.to_vec()),
            (state, "200 OK", None, "fixture-instance", plain.to_vec()),
            (state, "200 OK", Some("gzip"), "different-instance", gzip_state),
            (state, "200 OK", Some("gzip"), "fixture-instance", vec![0, 1, 2]),
            (state, "403 Forbidden", Some("gzip"), "fixture-instance", pack(br#"{"error":"Read access expired."}"#)),
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut request = BufReader::new(&stream).lines();
            assert_eq!(request.next().unwrap().unwrap(), format!("GET {path} HTTP/1.1"));
            let headers: Vec<_> = request.map(Result::unwrap).take_while(|line| !line.is_empty()).collect();
            assert!(headers.iter().any(|line| line == "authorization: Bearer fixture-token"));
            assert!(headers.iter().any(|line| line == "x-tot-instance: fixture-instance"));
            assert_eq!(headers.iter().any(|line| line == "accept-encoding: gzip"), path == state);
            let coding = encoding.map_or(String::new(), |value| format!("content-encoding: {value}\r\n"));
            write!(stream, "HTTP/1.1 {code}\r\ncontent-type: application/json\r\n{coding}x-tot-instance: {instance}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).unwrap();
            stream.write_all(&body).unwrap();
        }
    });
    assert_eq!(client.fetch_settings().unwrap().owner_name.as_deref(), Some("Fixture Owner"));
    assert!(client.fetch_lead_model_state().unwrap().is_tot_t3());
    assert_eq!(client.get_state::<Value>().unwrap_err(), "The host identity changed. Reconnect to Tot.");
    assert_eq!(client.get_state::<Value>().unwrap_err(), "The host returned an unreadable response.");
    assert_eq!(client.get_state::<Value>().unwrap_err(), "Read access expired.");
    fixture.join().unwrap();
}
