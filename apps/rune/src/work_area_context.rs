//! One on-demand report, scoped to the conversation currently beside the Work area.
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
pub struct Report {
    pub used: Option<u64>,
    pub limit: Option<u64>,
    pub input: Option<u64>,
    pub cached: Option<u64>,
    pub categories: Vec<Category>,
    pub turns: Vec<Turn>,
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
    pub error: Option<String>,
    pub metric: Metric,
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
        if let Some(tab) = self.context_mut() {
            tab.refresh = true;
        }
    }

    pub(crate) fn context_mut(&mut self) -> Option<&mut ContextTab> {
        match &mut self.active_tab_mut()?.kind {
            WorkTabKind::Context(tab) => Some(tab),
            _ => None,
        }
    }
    pub(crate) fn poll_context(
        &mut self,
        target: History,
        last: Option<&str>,
        streaming: bool,
    ) -> bool {
        let host = self.record_host().clone();
        let wake = self.waker().cloned();
        let Some(tab) = self.context_mut() else {
            return false;
        };
        // Drop the old receiver as well as the report on a chat switch.
        if tab.scope.as_ref() != Some(&target) {
            *tab = ContextTab {
                scope: Some(target.clone()),
                refresh: true,
                ..Default::default()
            };
        }
        if tab.refresh || (!streaming && tab.last.as_deref() != last && !tab.job.is_pending()) {
            tab.refresh = false;
            tab.last = if streaming {
                None
            } else {
                last.map(str::to_owned)
            };
            tab.error = None;
            if matches!(target, History::Empty | History::Unavailable) {
                tab.error = Some("Choose a conversation to see its context.".into());
                return true;
            }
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
            return true;
        }
        if let Some(result) = tab.job.take() {
            match result {
                Ok(report) => tab.report = Some(report),
                Err(e) => {
                    tab.report = None;
                    tab.error = Some(e);
                }
            }
            return true;
        }
        false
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
