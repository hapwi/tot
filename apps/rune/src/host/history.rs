use super::{Host, Message, ThreadItem};
use reqwest::StatusCode;
use serde::Deserialize;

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
    pub(super) fn from_thread_event(data: &str, project: bool) -> serde_json::Result<Self> {
        serde_json::from_str::<ThreadWindow>(data).map(|window| window.present(project))
    }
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
        self.client = reqwest::blocking::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .unwrap();
    }

    pub fn history_page(
        &self,
        thread: Option<&str>,
        project: bool,
        before: Option<&HistoryCursor>,
    ) -> Result<HistoryPage, String> {
        self.history_in_environment(thread, project, before, None)
    }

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
            let request = self
                .client
                .get(self.origin.join("/api/agent").unwrap())
                .query(&[("threadId", id)]);
            let request = if let Some(env) = environment { request.query(&[("environmentId", env)]) } else { request };
            let request = request.query(&[("view", if project { "messages" } else { "worker-progress" })]);
            let request = request.query(&[("trackMessageId", message_id)]);
            let response = self.send_request(match before {
                None => request.query(&[("window", "recent")]),
                Some(HistoryCursor::Thread(position)) => {
                    request.query(&[("beforePosition", position)])
                }
                Some(HistoryCursor::Project { position, item_id }) if project => {
                    request.query(&[("beforePosition", position)]).query(&[("beforeItemId", item_id)])
                }
                _ => return Err(HistoryError::Other("This history cursor belongs to Tot chat.".into())),
            }.header("accept", "application/json")).map_err(|error| {
                if project { HistoryError::BackendUnavailable } else { HistoryError::Other(error) }
            })?;
            if matches!(response.status(), StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND)
                || response.status().is_success() && !self.instance_matches(&response) {
                return Err(HistoryError::ThreadAccessLost);
            }
            let window: ThreadWindow = if response.status() == StatusCode::SERVICE_UNAVAILABLE
                && self.instance_matches(&response) {
                let body: serde_json::Value = response.json()
                    .map_err(|_| "The Tot host returned HTTP 503.".to_owned())?;
                if body["code"] == "conversation-backend-unavailable" {
                    return Err(HistoryError::BackendUnavailable);
                }
                let detail = body["error"].as_str().map(str::trim).filter(|text| !text.is_empty())
                    .unwrap_or("The Tot host returned HTTP 503.");
                return Err(HistoryError::Other(if detail.chars().count() > 360 {
                    format!("{}…", detail.chars().take(359).collect::<String>())
                } else {
                    detail.into()
                }));
            } else {
                self.validate_response(response)?.json()
                    .map_err(|_| "The host returned an unreadable response.".to_owned())?
            };
            window.present(project)
        } else {
            let request = self
                .client
                .get(self.origin.join("/api/messages").unwrap())
                .query(&[("limit", "50"), ("view", "native")]);
            let request = request.query(&[("trackMessageId", message_id)]);
            let window: MainWindow = self.execute(match before {
                None => request,
                Some(HistoryCursor::Main(cursor)) => request.query(&[("before", cursor)]),
                _ => {
                    return Err(HistoryError::Other("This history cursor belongs to a worker or project thread.".into()));
                }
            })?;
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
}
