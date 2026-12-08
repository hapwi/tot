use super::{Host, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{Mutex, OnceLock, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};

/// Kept per workspace window. Cloned Host handles (including the outbox) share its lease.
#[derive(Default)]
pub(crate) struct WindowBinding {
    key: OnceLock<uuid::Uuid>,
    pub(super) inline_registration: AtomicBool,
    context: Mutex<Option<WindowContext>>,
    registration: Mutex<Option<Registration>>,
}

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct WindowContext {
    pub visible: bool,
    pub open: bool,
    pub project: Option<String>,
    pub browser_id: Option<String>,
    pub native_preview: bool,
}
struct Registration {
    token: String,
    context: WindowContext,
    registered: Instant,
}

impl Host {
    pub(crate) fn set_window_context(&self, context: WindowContext) {
        *self.window.context.lock().unwrap() = Some(context);
    }

    fn registration_body(&self, context: &WindowContext) -> Value {
        let mut body = json!({
            "windowKey": self.window.key.get_or_init(uuid::Uuid::new_v4).to_string(),
            "nativePreview": context.native_preview, "visible": context.visible,
            "open": context.open, "projectId": context.project,
        });
        if let Some(id) = &context.browser_id { body["browserClientId"] = json!(id); }
        body
    }

    pub(super) fn bind_chat_window(&self, body: &mut Value) -> Result<(), String> {
        if self.window.inline_registration.load(Ordering::Relaxed) {
            if let Some(context) = self.window.context.lock().unwrap().as_ref() {
                body["chatWindow"] = self.registration_body(context);
            } else {
                body["clientBrowser"] = json!("none");
            }
        } else if let Some(token) = self.window_token()? {
            body["clientToken"] = json!(token);
        } else {
            body["clientBrowser"] = json!("none");
        }
        Ok(())
    }

    /// Serialize renewal off the UI thread. A cold send can register itself without waiting
    /// for the first poll. Reuse the same token across hide, navigation and socket reconnect.
    pub(crate) fn window_token(&self) -> Result<Option<String>, String> {
        let mut saved = self.window.registration.lock().unwrap();
        let Some(context) = self.window.context.lock().unwrap().clone() else {
            return Ok(None);
        };
        if let Some(last) = saved.as_ref()
            && last.context == context
            && last.registered.elapsed() < Duration::from_secs(10)
        {
            return Ok(Some(last.token.clone()));
        }
        let mut body = self.registration_body(&context);
        if let Some(reg) = saved.as_ref() {
            body["clientToken"] = json!(reg.token);
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Reply {
            client_token: String,
        }
        let reply: Reply = self.workbench_post("/api/workbench/client", &body)?;
        if reply.client_token.is_empty() {
            return Err("The host did not register this window.".into());
        }
        let token = reply.client_token;
        *saved = Some(Registration {
            context,
            token: token.clone(),
            registered: Instant::now(),
        });
        Ok(Some(token))
    }

    fn workbench_post<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        body: &Value,
    ) -> Result<T, String> {
        self.execute(
            self.client
                .post(self.origin.join(path).unwrap())
                .header("x-tot-request", "1")
                .json(body),
        )
    }

    pub(crate) fn checked_window_action(
        &self,
        token: &str,
    ) -> Result<Option<crate::work_window::Action>, String> {
        #[derive(Deserialize)]
        struct Pending {
            requests: Vec<crate::work_window::Action>,
        }
        let list: Pending = self.execute(
            self.client
                .get(self.origin.join("/api/workbench/actions").unwrap())
                .header("x-tot-client", token),
        )?;
        let Some(mut action) = list.requests.into_iter().next() else {
            return Ok(None);
        };
        use crate::work_window::Target;
        action.record = match &action.target {
            Target::Assignment { work_id } => Some(self.work_record(work_id, false, None)),
            Target::Coordinator { work_id } => Some(self.work_record(work_id, true, None)),
            _ => None,
        };
        let _: Value = self.workbench_post(
            "/api/workbench/action/check",
            &json!({"clientToken":token,"requestId":action.request_id}),
        )?;
        Ok(Some(action))
    }

    pub(crate) fn work_record(
        &self,
        id: &str,
        coordinator: bool,
        before: Option<u64>,
    ) -> Result<crate::work_area_record::WorkRecord, String> {
        use crate::work_area_record::{Event, RecordWorker, WorkRecord};
        if coordinator {
            #[derive(Deserialize)]
            struct Activity {
                status: String,
                items: Vec<Event>,
                #[serde(rename = "historyBefore")]
                before: Option<u64>,
            }
            let request = self
                .client
                .get(self.origin.join("/api/coordinator/activity").unwrap())
                .query(&[("workId", id)]);
            let page: Activity = self.execute(if let Some(pos) = before {
                request.query(&[("beforePosition", pos)])
            } else {
                request
            })?;
            return Ok(WorkRecord {
                key: format!("coordinator:{id}"),
                title: "Coordinator activity".into(),
                status: page.status,
                events: page.items,
                before: page.before,
                ..Default::default()
            });
        }
        #[derive(Deserialize)]
        struct Assignment {
            id: String,
            request: String,
            status: String,
            result: Option<String>,
            error: Option<String>,
            #[serde(default)]
            activity: Vec<Event>,
            run_id: Option<String>,
            project_id: Option<String>,
            execution: Option<Value>,
            #[serde(default)]
            workers: Vec<RecordWorker>,
        }
        let mut url = self.origin.join("/api/work/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(id);
        let work: Assignment = self.execute(self.client.get(url))?;
        if work.id != id {
            return Err("The host returned a different assignment.".into());
        }
        let phase = work
            .execution
            .as_ref()
            .and_then(|e| e["phase"].as_str())
            .unwrap_or("");
        let stop_run = matches!(phase, "running" | "reporting")
            .then(|| work.run_id.clone())
            .flatten();
        let verify = (phase == "unknown"
            && (work.run_id.is_some()
                || !work.workers.is_empty()
                || !matches!(work.status.as_str(), "saved" | "sending" | "queued")))
            || (work.error.is_some() && work.result.is_none());
        let title = work
            .request
            .lines()
            .next()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Assignment")
            .chars()
            .take(120)
            .collect();
        let mut rows = vec![work.request];
        rows.extend(work.result);
        rows.extend(work.error);

        Ok(WorkRecord {
            key: format!("assignment:{id}"),
            title,
            status: work.status,
            rows,
            events: work.activity,
            project_id: work.project_id,
            workers: work.workers,
            stop_run,
            verify,
            ..Default::default()
        })
    }

    pub(crate) fn reconcile_assignment(&self) -> Result<(), String> {
        let _: Value = self.workbench_post("/api/reconcile", &json!({}))?;
        Ok(())
    }

    pub(crate) fn stop_assignment(&self, id: &str, run: &str) -> Result<(), String> {
        let mut receipt: Value =
            self.workbench_post("/api/interrupt", &json!({"workId":id,"runId":run}))?;
        let deadline = Instant::now() + Duration::from_secs(60);
        while receipt["status"] == "pending" && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1500));
            receipt = self.execute(
                self.client
                    .get(self.origin.join("/api/interrupt").unwrap())
                    .query(&[("workId", id), ("runId", run)]),
            )?;
        }
        if receipt["status"] == "confirmed" {
            Ok(())
        } else {
            Err("Tot has not confirmed the stop for this run.".into())
        }
    }

    pub(crate) fn acknowledge_window_action(
        &self,
        token: &str,
        id: &str,
        mut outcome: Value,
    ) -> Result<(), String> {
        outcome["requestId"] = json!(id);
        outcome["clientToken"] = json!(token);
        let _: Value = self.workbench_post("/api/workbench/action/ack", &outcome)?;
        Ok(())
    }

    pub(crate) fn browser_registration(
        &self,
        instance_id: &str,
        hosting: bool,
    ) -> Result<(Url, String, String), String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Reply {
            client_id: String,
            ticket: String,
        }
        let reply: Reply = self.workbench_post("/api/desktop-browser", &json!({"action":"register",
            "instanceId":instance_id, "label":"Tot desktop", "hosting":hosting, "engine":if crate::browser_engine::chromium_requested() { "rune-chromium" } else { "rune-webkit" }}))?;
        if reply.client_id.len() != 64
            || !reply.client_id.bytes().all(|c| c.is_ascii_hexdigit())
            || reply.ticket.is_empty()
        {
            return Err("The host returned an invalid desktop browser registration.".into());
        }
        let mut url = self.origin.join("/api/desktop-browser/socket").unwrap();
        url.set_scheme(if self.origin.scheme() == "https" {
            "wss"
        } else {
            "ws"
        })
        .map_err(|_| "Invalid browser transport address.")?;
        Ok((url, reply.client_id, reply.ticket))
    }
}
