use crate::transcript::{Message, ThreadItem};
use reqwest::{
    Url,
    blocking::{Client, RequestBuilder},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub endpoint: String,
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub access_token: String,
}
#[derive(Clone)]
pub struct Host {
    origin: Url,
    request_origin: String,
    client: Client,
    instance: String,
    token: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub thread_id: Option<String>,
    pub project_id: Option<String>,
    #[serde(default)]
    pub last_activity_at_ms: u64,
    #[serde(default)]
    pub self_source: bool,
    #[serde(default)]
    pub workers: Vec<Worker>,
    #[serde(default)]
    pub working: bool,
    #[serde(default)]
    pub queued: bool,
    pub attention: Option<String>,
    #[serde(default)]
    teams: Vec<Team>,
}

#[derive(Clone, Deserialize)]
struct Team {
    owner: String,
    title: String,
    #[serde(rename = "ownerRun")]
    owner_run: Option<Run>,
    assignments: Vec<Assignment>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    title: String,
    thread_id: Option<String>,
    run: Option<Run>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worker {
    pub thread_id: String,
    pub title: String,
    #[serde(flatten)]
    pub run: Run,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub timing: Option<Timing>,
    pub active_run_id: Option<String>,
    pub run_id: Option<String>,
    pub status: String,
    pub title: Option<String>,
    pub attention: Option<String>,
    #[serde(default)]
    pub paused: bool,
    pub driver_kind: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timing {
    start_ms: u64,
    end_ms: Option<u64>,
}
impl Timing {
    pub fn is_live(&self) -> bool { self.end_ms.is_none() }
    pub fn elapsed(&self, host_now_ms: u64) -> String {
        let seconds = self.end_ms.unwrap_or(host_now_ms).saturating_sub(self.start_ms) / 1000;
        if seconds >= 3600 {
            format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
        } else {
            format!("{}:{:02}", seconds / 60, seconds % 60)
        }
    }
}
fn attention(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("question") => Some("Needs your response"),
        Some("approval") => Some("Approval needed"),
        _ => None,
    }
}
/// Splits a delegation brief into the role it names ("Act as the implementation sub-agent for
/// this task.") and what follows it.
fn brief(text: &str) -> (Option<&str>, &str) {
    let text = text.trim();
    if let Some(rest) = text.strip_prefix("Act as the ")
        && let Some(end) = rest.find(" for this task")
    {
        let after = rest[end + " for this task".len()..].trim_start_matches(['.', ':']);
        return (Some(rest[..end].trim()), after.trim());
    }
    (None, text)
}

/// A one-line task name from a thread title or brief: the first line that isn't delegation
/// boilerplate, cut at its first sentence. A title the host already cut short loses its
/// partial word instead of showing "integr...".
fn task_name(text: &str) -> Option<String> {
    let (_, rest) = brief(text);
    let line = rest
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("You are "))?;
    let line = line
        .strip_prefix("Task:")
        .or_else(|| line.strip_prefix("Goal:"))
        .unwrap_or(line)
        .trim();
    let (line, cut) = match line.strip_suffix("...").or_else(|| line.strip_suffix('…')) {
        Some(head) => (
            head.rsplit_once(' ').map_or(head, |(words, _)| words).trim_end_matches([',', ';', ':', ' ']),
            true,
        ),
        None => (line, false),
    };
    let sentence = line
        .char_indices()
        .find(|&(i, ch)| {
            matches!(ch, '.' | '!' | '?')
                && line[i + 1..].starts_with(' ')
                && i > 12
        })
        .map_or(line, |(i, _)| &line[..i]);
    let sentence = sentence.trim_end_matches('.').trim();
    if sentence.is_empty() {
        return None;
    }
    let mut name = sentence.to_string();
    if cut && sentence.len() == line.len() {
        name.push('…');
    }
    Some(name)
}

impl Worker {
    /// What the worker is doing, in words a person would use. Never the model or provider.
    pub fn task_title(&self) -> String {
        [Some(self.title.as_str()), self.run.title.as_deref()]
            .into_iter()
            .flatten()
            .find_map(task_name)
            .unwrap_or_else(|| "Untitled task".into())
    }
    /// The role a delegation brief gave the worker, such as "Implementation sub-agent".
    pub fn role(&self) -> Option<String> {
        let role = [Some(self.title.as_str()), self.run.title.as_deref()]
            .into_iter()
            .flatten()
            .find_map(|text| brief(text).0)?;
        let mut chars = role.chars();
        let first = chars.next()?;
        Some(first.to_uppercase().chain(chars).collect())
    }
    pub fn name(&self) -> &str {
        self.run
            .title
            .as_deref()
            .filter(|name| {
                !name.is_empty() && !name.starts_with("Act as the ")
            })
            .or(self.run.driver_kind.as_deref())
            .unwrap_or("Worker")
    }
}
impl Run {
    pub fn display_status(&self) -> &str {
        self.activity().unwrap_or(match self.status.as_str() {
            "completed" | "succeeded" => "Finished",
            "failed" => "Failed",
            "cancelled" | "interrupted" | "stopped" => "Stopped",
            status => status,
        })
    }
    pub fn activity(&self) -> Option<&'static str> {
        attention(self.attention.as_deref()).or_else(|| match self.status.as_str() {
            _ if self.paused => Some("Paused"),
            "paused" => Some("Paused"),
            "running" | "in_progress" => Some("Working"),
            "waiting" => Some("Waiting"),
            "pending" | "queued" => Some("Queued"),
            "preparing" | "starting" => Some("Starting"),
            _ => None,
        })
    }
}
impl Channel {
    pub(super) fn merge_team_runs(&mut self) {
        for team in &self.teams {
            let owner = team
                .owner_run
                .as_ref()
                .map(|run| (&team.owner, &team.title, run));
            let tasks = team.assignments.iter().filter_map(|task| {
                Some((task.thread_id.as_ref()?, &task.title, task.run.as_ref()?))
            });
            for (id, title, run) in owner.into_iter().chain(tasks) {
                let worker = Worker {
                    thread_id: id.clone(),
                    title: title.clone(),
                    run: run.clone(),
                };
                if let Some(existing) = self.workers.iter_mut().find(|w| w.thread_id == *id) {
                    let mut worker = worker;
                    if let Some(prefix) = worker.title.strip_suffix("...")
                        && existing.title.starts_with(prefix)
                        && existing.title.len() > worker.title.len()
                    {
                        worker.title = existing.title.clone();
                    }
                    *existing = worker;
                } else {
                    self.workers.push(worker);
                }
            }
        }
    }
    pub fn activity(&self) -> Option<&'static str> {
        attention(self.attention.as_deref())
            .or_else(|| {
                self.workers
                    .iter()
                    .find_map(|w| attention(w.run.attention.as_deref()))
            })
            .or_else(|| {
                if self.working {
                    Some("Working")
                } else if self.queued {
                    Some("Queued")
                } else {
                    None
                }
            })
    }
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    #[serde(default)]
    pub server_time_ms: u64,
    pub project_bots: Vec<Channel>,
    #[serde(default)]
    pub personas: Vec<Persona>,
}
#[derive(Deserialize)]
pub struct Persona {
    pub id: String,
    pub name: String,
}
#[derive(Deserialize)]
struct Messages {
    messages: Vec<Message>,
}
#[derive(Deserialize)]
struct Window {
    items: Vec<ThreadItem>,
}

impl Host {
    pub fn new(connection: Connection, paired_origin: Option<&str>) -> Result<Self, String> {
        let origin = Url::parse(&connection.endpoint).map_err(|_| "Invalid Tot host address.")?;
        let local = ["localhost", "127.0.0.1", "[::1]"].contains(&origin.host_str().unwrap_or(""));
        if !(origin.scheme() == "https"
            || (origin.scheme() == "http" && local && connection.access_token.is_empty()))
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || (!connection.access_token.is_empty() && connection.instance_id.is_empty())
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
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            origin,
            request_origin,
            client,
            instance: connection.instance_id,
            token: connection.access_token,
        })
    }
    fn response(&self, request: RequestBuilder) -> Result<reqwest::blocking::Response, String> {
        let mut request = request.header("origin", &self.request_origin);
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
            return Err(format!("The host returned {}.", response.status()));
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
        Ok(response)
    }
    fn execute<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, String> {
        let response = self.response(request.header("accept", "application/json"))?;
        response
            .json()
            .map_err(|_| "The host returned an unreadable response.".into())
    }
    pub fn project_mark(&self, project: &str) -> Option<rune::Image> {
        use std::{io::Read, sync::Arc};
        let response = self
            .response(
                self.client
                    .get(self.origin.join("/api/project-icon").ok()?)
                    .query(&[("projectId", project)]),
            )
            .ok()?;
        let mime = response
            .headers()
            .get("content-type")?
            .to_str()
            .ok()?
            .split(';')
            .next()?
            .to_owned();
        if !mime.starts_with("image/") {
            return None;
        }
        let mut data = Vec::new();
        const LIMIT: u64 = 4 * 1024 * 1024;
        response.take(LIMIT + 1).read_to_end(&mut data).ok()?;
        if data.len() > LIMIT as usize {
            return None;
        }
        let cache = rune::ImageCache::new(Arc::new(|| {}));
        let image = cache.load_mime(data, &mime, 40., 2.);
        image.wait().ok()?;
        Some(image)
    }
    pub fn project_opened(&self, id: &str) -> Result<(), String> {
        let _: Value = self.execute(
            self.client.post(self.origin.join("/api/projects/opened").unwrap())
                .header("x-tot-request", "1").json(&json!({ "id": id })),
        )?;
        Ok(())
    }
    pub fn catalog(&self) -> Result<Catalog, String> {
        self.execute::<Catalog>(self.client.get(self.origin.join("/api/act-as").unwrap()))
            .map(|mut catalog| {
                for channel in &mut catalog.project_bots {
                    channel.merge_team_runs();
                }
                catalog
            })
    }
    pub fn history(&self, thread: Option<&str>, project: bool) -> Result<Vec<Message>, String> {
        if let Some(id) = thread {
            let request = self
                .client
                .get(self.origin.join("/api/agent").unwrap())
                .query(&[("threadId", id), ("window", "recent")]);
            let window: Window = self.execute(request)?;
            return Ok(window
                .items
                .into_iter()
                .filter_map(|item| item.present(project))
                .collect());
        }
        self.execute::<Messages>(
            self.client
                .get(self.origin.join("/api/messages").unwrap())
                .query(&[("limit", "50")]),
        )
        .map(|m| m.messages)
    }
    pub fn steer(&self, thread: &str, run: &str, message: &str, id: &str) -> Result<(), String> {
        let receipt: Value = self.execute(
            self.client.post(self.origin.join("/api/agent/native-control").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({"action":"follow-up","mode":"steer","threadId":thread,"runId":run,"message":message,"clientRequestId":id})),
        )?;
        if receipt["threadId"].as_str() != Some(thread) || receipt["messageId"].as_str().is_none() {
            return Err("The host did not confirm delivery to this worker.".into());
        }
        Ok(())
    }
    pub fn send(&self, channel: Option<&str>, text: &str, message_id: &str) -> Result<(), String> {
        let (path, body) = match channel {
            Some(id) => (
                "/api/act-as/message",
                json!({"id":id,"messageId":message_id,"text":text,"clientBrowser":"none"}),
            ),
            None => (
                "/api/message",
                json!({"id":message_id,"text":text,"clientBrowser":"none"}),
            ),
        };
        let result: Value = self.execute(
            self.client
                .post(self.origin.join(path).unwrap())
                .header("x-tot-request", "1")
                .json(&body),
        )?;
        if channel.is_some() && result.get("delivered") != Some(&Value::Bool(true)) {
            return Err("Delivery unconfirmed. Retry this message.".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };
    #[test]
    fn project_channels_read_their_thread_and_deliver_to_the_same_bot() {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let fixture = thread::spawn(move || {
            for (method, path, reply) in [
                (
                    "GET",
                    "/api/act-as",
                    r#"{"projectBots":[{"id":"bot-golf","name":"Daily Golf","threadId":"golf","workers":[{"threadId":"ui","title":"Interface","status":"running"}]}]}"#,
                ),
                (
                    "GET",
                    "/api/agent?threadId=golf&window=recent",
                    r#"{"items":[{"type":"assistant_message","text":"Ready"}]}"#,
                ),
                ("POST", "/api/act-as/message", r#"{"delivered":true}"#),
                (
                    "GET",
                    "/api/messages?limit=50",
                    r#"{"messages":[{"role":"assistant","text":"Main thread"}]}"#,
                ),
            ] {
                let (mut socket, _) = server.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                assert_eq!(header, format!("{method} {path} HTTP/1.1\r\n"));
                let mut length = 0;
                let mut approved_origin = false;
                loop {
                    header.clear();
                    reader.read_line(&mut header).unwrap();
                    if header == "\r\n" {
                        break;
                    }
                    approved_origin |= header
                        .trim()
                        .eq_ignore_ascii_case("origin: https://controller.example");
                    if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        length = value.trim().parse().unwrap();
                    }
                }
                assert!(approved_origin);
                if method == "POST" {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let payload: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(payload["id"], "bot-golf");
                    assert_eq!(payload["text"], "How is the build?");
                    assert_eq!(payload["messageId"], "fixture-message-id");
                }
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",reply.len(),reply).unwrap();
            }
        });
        let host = Host::new(
            Connection {
                endpoint,
                instance_id: String::new(),
                access_token: String::new(),
            },
            Some("https://Controller.Example:443/"),
        )
        .unwrap();
        let channels = host.catalog().unwrap().project_bots;
        assert_eq!(channels[0].workers[0].title, "Interface");
        assert_eq!(
            host.history(channels[0].thread_id.as_deref(), true)
                .unwrap()[0]
                .text,
            "Ready"
        );
        host.send(
            Some(&channels[0].id),
            "How is the build?",
            "fixture-message-id",
        )
        .unwrap();
        assert_eq!(host.history(None, false).unwrap()[0].text, "Main thread");
        fixture.join().unwrap();
    }
}
