use crate::{
    local_host,
    supervisor::{ListenError, Supervisor},
};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc,
};

pub const ARG: &str = "--host-supervisor";
const ORDER: &[&str] = &["tot-local.service", "tot-chat.service"];

#[derive(Serialize, Deserialize)]
pub enum Operation {
    Install {
        bundle: PathBuf,
        diagnostic: PathBuf,
        stable_return: bool,
    },
    PrepareQuit {
        bundle: PathBuf,
        instance: String,
    },
}

pub struct HostSession {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
}

impl HostSession {
    pub fn has_exited(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|status| status.is_some())
    }

    pub fn listen(directory: &Path) -> Result<Self, ListenError> {
        let spawn_error = ListenError::Failed("Could not start the Tot host supervisor.");
        let mut child = Command::new(
            std::env::current_exe()
                .map_err(|_| ListenError::Failed("Could not locate the Tot app."))?,
        )
        .arg(ARG)
        .arg(directory)
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| spawn_error)?;
        let mut session = Self {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().expect("piped child stdout")),
            child,
        };
        match session.reply() {
            Ok(Ok(())) => Ok(session),
            Ok(Err(error)) if error == "owned" => Err(ListenError::Owned),
            _ => Err(ListenError::Failed(
                "Could not open the Tot host supervisor.",
            )),
        }
    }

    pub fn request(&mut self, operation: Operation) -> Result<(), String> {
        let input = self
            .input
            .as_mut()
            .ok_or("The Tot host is shutting down.")?;
        serde_json::to_writer(&mut *input, &operation).map_err(|_| stopped())?;
        input.write_all(b"\n").map_err(|_| stopped())?;
        self.reply()?
    }

    fn reply(&mut self) -> Result<Result<(), String>, String> {
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| stopped())?;
        serde_json::from_str(&line).map_err(|_| stopped().into())
    }
}

impl Drop for HostSession {
    fn drop(&mut self) {
        drop(self.input.take());
        let _ = self.child.wait();
    }
}

fn stopped() -> &'static str {
    "The Tot host supervisor stopped. Reopen Tot to try again."
}

pub fn run(directory: PathBuf) -> Result<(), String> {
    let write_reply = |result: Result<(), String>| -> std::io::Result<()> {
        let mut out = std::io::stdout().lock();
        serde_json::to_writer(&mut out, &result)?;
        out.write_all(b"\n")?;
        out.flush()
    };
    let attached = Arc::new(AtomicBool::new(true));
    let (send, requests) = mpsc::sync_channel(1);
    let pipe_attached = Arc::clone(&attached);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if send.send(line).is_err() {
                break;
            }
        }
        pipe_attached.store(false, Ordering::Release);
    });
    let supervisor = match Supervisor::listen_owned(directory.clone(), attached) {
        Ok(supervisor) => supervisor,
        Err(error) => {
            let _ = write_reply(Err(match &error {
                ListenError::Owned => "owned".into(),
                error => error.to_string(),
            }));
            return Err(error.to_string());
        }
    };
    if write_reply(Ok(())).is_ok() {
        for line in requests {
            let result = match serde_json::from_str(&line) {
                Ok(Operation::Install {
                    bundle,
                    diagnostic,
                    stable_return,
                }) => local_host::run_installer(&bundle, &directory, &diagnostic, stable_return),
                Ok(Operation::PrepareQuit { bundle, instance }) => {
                    local_host::prepare_quit(&bundle, &directory, &instance)
                }
                Err(_) => Err("Unknown Tot host operation.".into()),
            };
            if write_reply(result).is_err() {
                break;
            }
        }
    }
    // The only writer is the app. EOF follows explicit quit, lost display, or hard exit.
    // An installer already accepted on that pipe finishes before either service stops.
    supervisor.close(ORDER);
    Ok(())
}
