use super::{Host, Message, ThreadItem};
use reqwest::{Response, StatusCode, header};
use serde::{Deserialize, de::DeserializeOwned};
use std::io::Read;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HistoryCursor {
    Main(String),
    Thread(u64),
    Project { position: u64, item_id: String },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum HistoryError {
    BackendUnavailable,
    ThreadAccessLost,
    Other(String),
}

impl From<String> for HistoryError {
    fn from(message: String) -> Self { Self::Other(message) }
}

impl HistoryError {
    pub(crate) fn message(self) -> String {
        match self {
            Self::BackendUnavailable => "Tot’s conversation backend is temporarily unavailable.".into(),
            Self::ThreadAccessLost => "Conversation history is no longer available. Reconnect to Tot.".into(),
            Self::Other(message) => message,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SendPhase {
    Sending,
    Received,
    Queued,
    Starting,
    Working,
    Unconfirmed,
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
pub struct TrackedSend {
    pub id: String,
    pub working: bool,
    pub phase: Option<SendPhase>,
}

pub struct HistoryPage {
    pub tracked_send: Option<TrackedSend>,
    pub messages: Vec<Message>,
    pub earlier_conversation: Option<Message>,
    pub older: Option<HistoryCursor>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MainWindow {
    tracked_send: Option<TrackedSend>,
    messages: Vec<Message>,
    #[serde(default)]
    has_older: bool,
    cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadWindow {
    tracked_send: Option<TrackedSend>,
    items: Vec<ThreadItem>,
    earlier_conversation: Option<ThreadItem>,
    history_before: Option<u64>,
}

impl HistoryPage {
    pub(crate) fn from_thread_event(data: &str, project: bool) -> serde_json::Result<Self> {
        serde_json::from_str::<ThreadWindow>(data).map(|window| window.present(project))
    }

    pub(crate) fn from_thread_value(value: &serde_json::Value, project: bool) -> serde_json::Result<Self> {
        ThreadWindow::deserialize(value).map(|window| window.present(project))
    }
}

async fn history_json<T: DeserializeOwned>(response: Response) -> Result<T, HistoryError> {
    let gzip = response.headers().get(header::CONTENT_ENCODING)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"gzip"));
    let unreadable = || HistoryError::Other("The host returned an unreadable response.".into());
    let bytes = response.bytes().await.map_err(|_| unreadable())?;
    let mut decoded = Vec::new();
    let json = if gzip {
        flate2::read::GzDecoder::new(bytes.as_ref()).read_to_end(&mut decoded).map_err(|_| unreadable())?;
        decoded.as_slice()
    } else {
        bytes.as_ref()
    };
    serde_json::from_slice(json).map_err(|_| unreadable())
}

impl ThreadWindow {
    fn present(self, project: bool) -> HistoryPage {
        let older = self.history_before.filter(|p| *p > 0).map(|position| {
            if project && let Some(item_id) = self.items.first().and_then(ThreadItem::stable_id) {
                HistoryCursor::Project { position, item_id: item_id.to_owned() }
            } else {
                HistoryCursor::Thread(position)
            }
        });
        HistoryPage {
            tracked_send: self.tracked_send,
            earlier_conversation: self.earlier_conversation.and_then(|item| item.present(project)),
            messages: self.items.into_iter().filter_map(|item| item.present(project)).collect(),
            older,
        }
    }
}

impl Host {
    #[cfg(test)]
    pub(crate) fn set_history_fixture_timeout(&mut self, timeout: std::time::Duration) {
        self.history_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .unwrap();
    }

    #[cfg(test)]
    pub fn history_page(
        &self,
        thread: Option<&str>,
        project: bool,
        before: Option<&HistoryCursor>,
    ) -> Result<HistoryPage, String> {
        self.history_in_environment(thread, project, before, None)
    }

    #[cfg(test)]
    pub(crate) fn history_in_environment(
        &self, thread: Option<&str>, project: bool, before: Option<&HistoryCursor>, environment: Option<&str>,
    ) -> Result<HistoryPage, String> {
        self.history_with_receipt(thread, project, before, environment, None).map_err(HistoryError::message)
    }

    pub(crate) fn history_with_receipt(
        &self, thread: Option<&str>, project: bool, before: Option<&HistoryCursor>,
        environment: Option<&str>, message_id: Option<&str>,
    ) -> Result<HistoryPage, HistoryError> {
        let page = if let Some(id) = thread {
            crate::worker_history::history_runtime().ok_or_else(|| "Could not start the history reader.".to_owned())?
                .block_on(self.read_thread(id, project, before, environment, message_id, false))?
        } else {
            let limit = if before.is_none() { "10" } else { "50" };
            let request = self
                .client
                .get(self.origin.join("/api/messages").unwrap())
                .query(&[("limit", limit), ("view", "native")]);
            let request = request.query(&[("trackMessageId", message_id)]);
            let request = match before {
                None => request,
                Some(HistoryCursor::Main(cursor)) => request.query(&[("before", cursor)]),
                _ => {
                    return Err(HistoryError::Other("This history cursor belongs to a worker or project thread.".into()));
                }
            };
            let request = request
                .header("accept", "application/json")
                .header(header::ACCEPT_ENCODING, "gzip");
            let response = match self.send_request(request) {
                Ok(response) => response,
                Err(error) => {
                    return Err(if before.is_none() {
                        HistoryError::BackendUnavailable
                    } else {
                        HistoryError::Other(error)
                    });
                }
            };
            let status = response.status();
            let instance_matches = self.instance_matches(&response);
            if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
                || (status.is_success() && !instance_matches)
            {
                return Err(HistoryError::ThreadAccessLost);
            }
            let response = self.validate_response(response)?;
            let window: MainWindow = Self::decode_blocking_json(response, "The host returned an unreadable response.")?;
            HistoryPage {
                tracked_send: window.tracked_send,
                earlier_conversation: None,
                older: window
                    .cursor
                    .filter(|c| window.has_older && !c.is_empty())
                    .map(HistoryCursor::Main),
                messages: window.messages,
            }
        };
        if before.is_some() && before == page.older.as_ref() {
            return Err(HistoryError::Other("The host returned the same history page. Try again.".into()));
        }
        Ok(page)
    }
    pub(crate) async fn read_worker_detail(
        &self, thread: &str, item: &str,
    ) -> Result<crate::transcript::WorkerDetail, HistoryError> {
        #[derive(Deserialize)]
        struct Response { detail: Option<crate::transcript::WorkerDetail> }

        let mut request = self.history_client.get(self.origin.join("/api/worker-activity").unwrap())
            .header("accept", "application/json").header(header::ACCEPT_ENCODING, "gzip")
            .header("origin", &self.request_origin)
            .query(&[("threadId", thread), ("itemId", item)]);
        if !self.token.is_empty() { request = request.bearer_auth(&self.token); }
        if !self.instance.is_empty() { request = request.header("x-tot-instance", &self.instance); }
        let response = request.send().await.map_err(|_| HistoryError::BackendUnavailable)?;
        let status = response.status();
        let instance_matches = self.instance.is_empty() || response.headers().get("x-tot-instance")
            .and_then(|value| value.to_str().ok()) == Some(self.instance.as_str());
        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
            || status.is_success() && !instance_matches {
            return Err(HistoryError::ThreadAccessLost);
        }
        if status == StatusCode::NOT_FOUND { return Ok(Default::default()); }
        if !status.is_success() { return Err(HistoryError::BackendUnavailable); }
        let body: Response = history_json(response).await
            .map_err(|_| HistoryError::Other("The host returned unreadable activity details.".into()))?;
        Ok(body.detail.unwrap_or_default())
    }

    pub(crate) async fn read_thread(
        &self, id: &str, project: bool, before: Option<&HistoryCursor>,
        environment: Option<&str>, message_id: Option<&str>, messages_first: bool,
    ) -> Result<HistoryPage, HistoryError> {
        let mut request = self.history_client.get(self.origin.join("/api/agent").unwrap())
            .header("accept", "application/json").header(header::ACCEPT_ENCODING, "gzip")
            .header("origin", &self.request_origin)
            .query(&[("threadId", id)]);
        if !self.token.is_empty() { request = request.bearer_auth(&self.token); }
        if !self.instance.is_empty() { request = request.header("x-tot-instance", &self.instance); }
        if let Some(env) = environment { request = request.query(&[("environmentId", env)]); }
        request = request.query(&[("view", if project { "messages" } else { "worker-progress" })]);
        // Cancelling this request drops the connection. The host can skip a page
        // still in its queue without affecting other requests on the socket.
        if !project { request = request.query(&[("cancelOnDisconnect", "1")]); }
        if messages_first { request = request.query(&[("detail", "messages")]); }
        request = request.query(&[("trackMessageId", message_id)]);
        let response = match before {
            None => request.query(&[("window", "recent")]),
            Some(HistoryCursor::Thread(position)) => request.query(&[("beforePosition", position)]),
            Some(HistoryCursor::Project { position, item_id }) if project => {
                request.query(&[("beforePosition", position)]).query(&[("beforeItemId", item_id)])
            }
            _ => return Err("This history cursor belongs to Tot chat.".to_owned().into()),
        }.send().await.map_err(|error| {
            if project || before.is_none() { HistoryError::BackendUnavailable }
            else if error.is_timeout() && !error.is_connect() { "The Tot host did not respond in time.".to_owned().into() }
            else { "Could not reach the Tot host.".to_owned().into() }
        })?;
        let status = response.status();
        let instance_matches = self.instance.is_empty() || response.headers().get("x-tot-instance")
            .and_then(|value| value.to_str().ok()) == Some(self.instance.as_str());
        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND)
            || status.is_success() && !instance_matches {
            return Err(HistoryError::ThreadAccessLost);
        }
        if !status.is_success() {
            let body = history_json::<serde_json::Value>(response).await.ok();
            if status == StatusCode::SERVICE_UNAVAILABLE && instance_matches
                && body.as_ref().is_some_and(|body| body["code"] == "conversation-backend-unavailable") {
                return Err(HistoryError::BackendUnavailable);
            }
            let detail = body.as_ref().and_then(|body| body["error"].as_str()).map(str::trim)
                .filter(|text| !text.is_empty()).map(|text| {
                    if text.chars().count() > 360 { format!("{}…", text.chars().take(359).collect::<String>()) }
                    else { text.to_owned() }
                });
            return Err(detail.unwrap_or_else(|| format!("The host returned {status}.")).into());
        }
        let window: ThreadWindow = history_json(response).await?;
        let page = window.present(project);
        if before.is_some() && before == page.older.as_ref() {
            return Err("The host returned the same history page. Try again.".to_owned().into());
        }
        Ok(page)
    }

}
