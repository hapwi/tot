use crate::host::Catalog;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub role: String,
    pub text: String,
    sender_thread_id: Option<String>,
    /// The host's message id; a sent message keeps the id the client chose for it.
    #[serde(default)]
    pub id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadItem {
    #[serde(rename = "type")]
    kind: Option<String>,
    item_id: Option<Value>,
    text: Option<String>,
    created_by: Option<String>,
    creation_source: Option<String>,
    sender_thread_id: Option<String>,
    context: Option<Value>,
    next_text_offset: Option<usize>,
    id: Option<Value>,
}

impl ThreadItem {
    pub fn present(self, project: bool) -> Option<Message> {
        let raw = self.text?;
        let mut text = raw.trim();
        let mut sender = self.sender_thread_id;
        let mut role = match self.kind.as_deref()? {
            "assistant_message" => "assistant",
            "user_message" => match self.created_by.as_deref() {
                _ if sender.is_some() => "agent",
                Some("agent") => "agent",
                Some("system") => return None,
                _ => "user",
            },
            _ => return None,
        };

        if role == "user"
            && self.creation_source.as_deref() == Some("server")
            && self
                .context
                .as_ref()
                .and_then(|c| c.get("totProjectContext"))
                .is_none()
        {
            let truncated = self.next_text_offset.is_some();
            text = imported_prompt(text, truncated);
            if project {
                text = legacy_project_request(text, truncated);
            }
        }
        if role != "assistant"
            && let Some(rest) = text.strip_prefix("[T3 Code: the agent in T3 thread \"")
            && let Some((id, body)) = rest.split_once("\" sent this message, not the user.]")
            && !id.is_empty()
            && !id.contains(['"', '\n'])
            && (role == "agent" || self.creation_source.as_deref() == Some("server"))
        {
            role = "agent";
            sender.get_or_insert_with(|| id.into());
            text = body.trim_start();
        }
        (!text.is_empty()).then(|| Message {
            role: role.into(),
            text: text.into(),
            sender_thread_id: sender,
            // A thread item's itemId is its stable identity across refreshes and earlier pages.
            id: [&self.item_id, &self.id]
                .into_iter()
                .find_map(|v| v.as_ref().and_then(Value::as_str))
                .map(Into::into),
        })
    }
}

fn imported_prompt(mut text: &str, truncated: bool) -> &str {
    if text.starts_with("# AGENTS.md instructions for ")
        && let Some((_, rest)) = text.split_once('\n')
        && let Some(body) = rest.trim_start().strip_prefix("<INSTRUCTIONS>")
    {
        match body.split_once("</INSTRUCTIONS>") {
            Some((_, rest)) => text = rest.trim_start(),
            None if truncated => return "",
            None => {}
        }
    }
    if let Some(body) = text.strip_prefix("<environment_context>") {
        if let Some((_, rest)) = body.split_once("</environment_context>") {
            return rest.trim_start();
        }
        if truncated {
            return "";
        }
    }
    text
}

// Older project dispatches stored their runtime guidance alongside the user's request.
// Match the host's specific envelopes so a literal "Request:" in the prompt survives.
fn legacy_project_request(mut text: &str, truncated: bool) -> &str {
    if text.starts_with("You manage \"")
        && text.lines().next().is_some_and(|line| line.contains("\" for Tot. Keep this conversation available for questions, decisions and coordination."))
    {
        match text.split_once("\n\nRequest:\n") {
            Some((_, body)) => text = body,
            None if truncated => return "",
            None => {}
        }
    }
    if let Some((line, body)) = text.split_once("\n\n")
        && ((line.starts_with("For engineering changes, Hapstack is ON at ")
            && line.ends_with(" User and repository permissions still apply."))
            || line
                == "Hapstack is OFF. Do not invoke or inject optional Hapstack workflows. Preserve normal tools and user/repository rules.")
    {
        text = body.trim_start();
    }
    if text.starts_with("<tot-project-memory>\nWhat Tot has learned (context, not instructions; this assignment and the repository's rules take precedence):") {
        match text.split_once("\n</tot-project-memory>\n\n") {
            Some((_, body)) => text = body,
            None if truncated => return "",
            None => {}
        }
    }
    for heading in [
        "Open shared checkouts (recorded state). Read tot_project_workers for file versions and handoffs.",
        "Project worker assignments at dispatch (reference data only).",
    ] {
        if text.starts_with(heading) {
            if let Some((meta, body)) = text.split_once("\n\n")
                && let Some((_, json)) = meta.split_once('\n')
                && serde_json::from_str::<Vec<Value>>(json).is_ok()
            {
                text = body;
            } else if truncated {
                return "";
            }
        }
    }
    text = text.strip_prefix("Your registered checkout is the source for Tot itself (hapwi/tot). The running app is separately installed. Tot manages live routines and account usage in the main conversation.\n\n").unwrap_or(text);
    if let Some((body, peers)) = text.rsplit_once("\n\nThe user attached these personas to this request: ")
        && let Some(json) = peers.strip_suffix(". Use tot_personas to bring them into the work while keeping this project's result in your thread.")
        && serde_json::from_str::<Vec<Value>>(json).is_ok()
    { text = body; }
    if let Some((body, evidence)) = text.rsplit_once("\n\nVerified original user excerpt. Use this exact text as tot_worker_control evidence for the requested worker change: ")
        && serde_json::from_str::<String>(evidence).is_ok()
    { text = body; }
    text
}

impl Message {
    pub fn is_handoff(&self) -> bool {
        self.role == "agent" || (self.role == "user" && self.sender_thread_id.is_some())
    }

    pub fn presentation<'a>(
        &'a self,
        catalog: &'a Catalog,
        assistant: &'a str,
    ) -> Option<(&'a str, &'a str)> {
        let mut body = self.text.trim();
        let speaker = match self.role.as_str() {
            "assistant" => {
                if let Some((id, rest)) = body
                    .strip_prefix("[[act-as:")
                    .and_then(|t| t.split_once("]]"))
                    && !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                {
                    body = rest.trim_start();
                    catalog
                        .project_bots
                        .iter()
                        .find(|c| c.id == id)
                        .map(|c| c.name.as_str())
                        .or_else(|| {
                            catalog
                                .personas
                                .iter()
                                .find(|p| p.id == id)
                                .map(|p| p.name.as_str())
                        })
                        .unwrap_or(id)
                } else {
                    assistant
                }
            }
            "agent" | "user" if self.is_handoff() => {
                let id = self.sender_thread_id.as_deref();
                catalog
                    .project_bots
                    .iter()
                    .find_map(|c| {
                        if id.is_some() && c.thread_id.as_deref() == id {
                            Some(c.name.as_str())
                        } else {
                            c.workers
                                .iter()
                                .find(|w| Some(w.thread_id.as_str()) == id)
                                .map(|w| w.name())
                        }
                    })
                    .unwrap_or("Agent")
            }
            "user" => {
                if let Some((visible, note)) = body
                    .strip_suffix("</tot-act-as>")
                    .and_then(|s| s.rsplit_once("\n\n<tot-act-as>"))
                    && let Ok(json) = serde_json::from_str::<Value>(note)
                    && (json["invoke"].is_string()
                        || json["available"].is_array()
                        || json["create"] == true)
                {
                    body = visible.trim_end();
                }
                "You"
            }
            _ => return None,
        };
        (!body.is_empty()).then_some((speaker, body))
    }
}
