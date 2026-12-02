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
    #[serde(default)]
    pub workers: Vec<Worker>,
    #[serde(default)]
    pub working: bool,
    pub attention: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worker {
    pub thread_id: String,
    pub title: String,
    pub status: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    project_bots: Vec<Channel>,
}
#[derive(Deserialize)]
pub struct Message {
    pub role: String,
    pub text: String,
}
#[derive(Deserialize)]
struct Messages {
    messages: Vec<Message>,
}
#[derive(Deserialize)]
struct ThreadItem {
    #[serde(rename = "type")]
    kind: Option<String>,
    text: Option<String>,
}
#[derive(Deserialize)]
struct Window {
    items: Vec<ThreadItem>,
}

impl Host {
    pub fn new(connection: Connection) -> Result<Self, String> {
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
        let client = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            origin,
            client,
            instance: connection.instance_id,
            token: connection.access_token,
        })
    }
    fn execute<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, String> {
        let mut request = request
            .header("origin", self.origin.origin().ascii_serialization())
            .header("accept", "application/json");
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
        response
            .json()
            .map_err(|_| "The host returned an unreadable response.".into())
    }
    pub fn channels(&self) -> Result<Vec<Channel>, String> {
        self.execute::<Catalog>(self.client.get(self.origin.join("/api/act-as").unwrap()))
            .map(|c| c.project_bots)
    }
    pub fn history(&self, thread: Option<&str>) -> Result<Vec<Message>, String> {
        if let Some(id) = thread {
            let request = self
                .client
                .get(self.origin.join("/api/agent").unwrap())
                .query(&[("threadId", id), ("window", "recent")]);
            let window: Window = self.execute(request)?;
            return Ok(window
                .items
                .into_iter()
                .filter_map(|i| {
                    let role = match i.kind.as_deref() {
                        Some("user_message") => "user",
                        Some("assistant_message") => "assistant",
                        _ => return None,
                    };
                    Some(Message {
                        role: role.into(),
                        text: i.text?,
                    })
                })
                .collect());
        }
        self.execute::<Messages>(
            self.client
                .get(self.origin.join("/api/messages").unwrap())
                .query(&[("limit", "50")]),
        )
        .map(|m| m.messages)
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
                loop {
                    header.clear();
                    reader.read_line(&mut header).unwrap();
                    if header == "\r\n" {
                        break;
                    }
                    if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        length = value.trim().parse().unwrap();
                    }
                }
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
        let host = Host::new(Connection {
            endpoint,
            instance_id: String::new(),
            access_token: String::new(),
        })
        .unwrap();
        let channels = host.channels().unwrap();
        assert_eq!(channels[0].workers[0].title, "Interface");
        assert_eq!(
            host.history(channels[0].thread_id.as_deref()).unwrap()[0].text,
            "Ready"
        );
        host.send(
            Some(&channels[0].id),
            "How is the build?",
            "fixture-message-id",
        )
        .unwrap();
        assert_eq!(host.history(None).unwrap()[0].text, "Main thread");
        fixture.join().unwrap();
    }
}
