//! On-demand context reports. Cache only summaries and in-flight reads, never transcripts.
use crate::{
    History,
    work_area::{WorkAreaState, WorkTab, WorkTabKind},
};
use rune::Latest;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct Category {
    pub label: String,
    pub tokens: u64,
    pub estimated: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub details: Vec<ContextPart>,
}
#[derive(Serialize, Deserialize)]
pub struct ContextPart {
    pub label: String,
    pub count: u64,
    pub tokens: u64,
}
#[derive(Serialize, Deserialize)]
pub struct Turn {
    pub ordinal: u64,
    pub used: u64,
    pub limit: Option<u64>,
    pub input: Option<u64>,
    pub cached: Option<u64>,
    pub output: Option<u64>,
    pub reasoning: Option<u64>,
    pub updated: String,
}
#[derive(Serialize, Deserialize)]
pub struct InputUsage {
    pub input: Option<u64>,
    pub cached: Option<u64>,
    pub uncached: Option<u64>,
    pub partial: bool,
}
#[derive(Serialize, Deserialize)]
pub struct ThreadUsage {
    pub role: String,
    pub label: String,
    #[serde(flatten)]
    pub tokens: InputUsage,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestUsage {
    pub ordinal: u64,
    pub requested_at: String,
    pub shared: bool,
    #[serde(flatten)]
    pub tokens: InputUsage,
    pub roles: Vec<ThreadUsage>,
}
#[derive(Serialize, Deserialize)]
pub struct Report {
    pub used: Option<u64>,
    pub limit: Option<u64>,
    pub input: Option<u64>,
    pub cached: Option<u64>,
    pub categories: Vec<Category>,
    pub turns: Vec<Turn>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requests: Vec<RequestUsage>,
}

#[derive(Default, PartialEq, Clone, Copy)]
pub enum Metric {
    #[default]
    Added,
    Total,
    Cache,
}
#[derive(Default)]
pub struct ContextTab {
    scope: Option<History>,
    last: Option<String>,
    job: Latest<Result<Report, String>>,
    pub report: Option<Report>,
    pub meter: Option<(u64, u64)>,
    after_stream: bool,
    pub error: Option<String>,
    pub metric: Metric,
    pub request: Option<u64>,
    pub raw: bool,
    pub refresh: bool,
    pub selected: Option<String>,
    pub from_tile: bool,
}

impl WorkAreaState {
    pub(crate) fn open_context(&mut self) {
        self.picker = None;
        let index = self
            .tabs
            .iter()
            .position(|t| matches!(t.kind, WorkTabKind::Context(_)))
            .unwrap_or_else(|| {
                self.tabs.push(WorkTab {
                    id: crate::browser_engine::next_tab_id(),
                    kind: WorkTabKind::Context(Box::default()),
                });
                self.tabs.len() - 1
            });
        self.active = Some(index);
        if let Some(tab) = self.context_mut() && tab.error.is_some() {
            tab.refresh = true;
        }
    }

    pub(crate) fn context_mut(&mut self) -> Option<&mut ContextTab> {
        match &mut self.active_tab_mut()?.kind {
            WorkTabKind::Context(tab) => Some(tab),
            _ => None,
        }
    }

    pub(crate) fn remember_context(&mut self, mut tab: Box<ContextTab>) {
        if !matches!(tab.scope, None | Some(History::Empty | History::Unavailable)) {
            // Keep the receiver too. Closing and reopening during a read must not start a second one.
            tab.raw = false;
            tab.refresh |= tab.error.is_some();
            self.recent_context.push_front(tab);
            self.recent_context.truncate(6);
        }
    }

    pub(crate) fn poll_context(
        &mut self,
        target: History,
        last: Option<&str>,
        streaming: bool,
        meter: Option<(u64, u64)>,
    ) -> bool {
        let host = self.record_host().clone();
        let wake = self.waker().cloned();
        let Some(WorkTabKind::Context(current)) = self.active_tab_mut().map(|t| &mut t.kind) else {
            return false;
        };
        let switched = current.scope.as_ref() != Some(&target);
        if switched {
            let previous = std::mem::take(current);
            let restored = self.recent_context.iter().position(|t| t.scope.as_ref() == Some(&target))
                .and_then(|index| self.recent_context.remove(index));
            self.remember_context(previous);
            let tab = self.context_mut().unwrap();
            *tab = restored.map(|t| *t).unwrap_or_else(|| ContextTab {
                scope: Some(target.clone()),
                refresh: true,
                ..Default::default()
            });
        }
        let tab = self.context_mut().unwrap();
        let mut changed = switched || tab.meter != meter;
        // The lightweight meter can finish after the report for the same reply.
        // Reconcile once per new reading, even if another read is still in flight.
        if tab.meter != meter && let Some((used, limit)) = meter
            && tab.report.as_ref().is_some_and(|r| r.used != Some(used) || r.limit != Some(limit))
        {
            tab.refresh = true;
        }
        tab.meter = meter;
        if matches!(target, History::Empty | History::Unavailable) {
            if switched {
                tab.error = Some("Choose a conversation to see its context.".into());
            }
            return changed;
        }
        if let Some(result) = tab.job.take() {
            match result {
                Ok(report) => tab.report = Some(report),
                Err(e) => tab.error = Some(e),
            }
            changed = true;
        }
        tab.after_stream |= streaming;
        let new_turn = !streaming && (tab.after_stream || tab.last.as_deref() != last);
        if (tab.refresh || new_turn) && !tab.job.is_pending() {
            tab.refresh = false;
            tab.after_stream = streaming;
            tab.last = last.map(str::to_owned);
            tab.error = None;
            if let Some(w) = wake {
                tab.job.set_waker(w);
            }
            tab.job.request((), move |_| match target {
                History::Main => host.context_usage(None, None),
                History::Thread(id) | History::OwnedWorker { thread: id, .. } => {
                    host.context_usage(Some(&id), None)
                }
                History::WorkerReference(id, env) => host.context_usage(Some(&id), env.as_deref()),
                _ => unreachable!(),
            });
            changed = true;
        }
        changed
    }
}

impl ContextTab {
    pub fn loading(&self) -> bool {
        self.job.is_pending()
    }
}

/// Refresh between replies. Never request a transcript or poll on token deltas.
#[derive(Default)]
pub(crate) struct Meter {
    target: Option<History>,
    last: Option<String>,
    job: Latest<Option<(u64, u64)>>,
    pub reading: Option<(u64, u64)>,
}
impl Meter {
    pub fn clear(&mut self) -> bool {
        if self.target.is_none() { return false; }
        *self = Self::default();
        true
    }

    pub fn poll(
        &mut self,
        target: History,
        message: Option<&crate::transcript::Message>,
        host: &crate::host::Host,
        wake: Option<&rune::Waker>,
    ) -> bool {
        let changed = self.target.as_ref() != Some(&target);
        if changed {
            *self = Self {
                target: Some(target.clone()),
                ..Default::default()
            };
        }
        if let Some(message) = message
            && !message.streaming
            && message.role == "assistant"
            && (changed || self.last != message.id)
            && matches!(target, History::Main | History::Thread(_))
        {
            self.last = message.id.clone();
            let host = host.clone();
            if let Some(w) = wake {
                self.job.set_waker(w.clone());
            }
            self.job.request((), move |_| {
                host.context_meter(match &target {
                    History::Thread(id) => Some(id.as_str()),
                    _ => None,
                })
            });
        }
        if let Some(reading) = self.job.take() {
            self.reading = reading;
            return true;
        }
        changed
    }
}
