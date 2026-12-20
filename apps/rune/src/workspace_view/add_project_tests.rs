//! Add project routes browse and add to the one host the user chose, never mixing listings.

use super::*;
use crate::tests::{find, press, settle, state};
use rune::{Env, KeyEvent, Mods, Runtime};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;

/// A host that answers `/api/projects/browse` and `/api/projects/add`, reporting each request.
fn host(machine: &'static str, root: &'static str) -> (String, mpsc::Receiver<(String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (sent, seen) = mpsc::channel();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { return };
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut size = 0;
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                if header.trim().is_empty() { break; }
                if let Some(v) = header.to_ascii_lowercase().strip_prefix("content-length:") { size = v.trim().parse().unwrap(); }
            }
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let path = line.split_whitespace().nth(1).unwrap_or("").to_owned();
            let body = String::from_utf8(body).unwrap();
            let data = if path == "/api/projects/browse" {
                format!(r#"{{"path":"{root}","parent":null,"machine":"{machine}","folders":[{{"name":"app","path":"{root}/app","repository":true}}]}}"#)
            } else {
                r#"{"ok":true}"#.to_owned()
            };
            let _ = sent.send((path, body));
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}", data.len()).unwrap();
        }
    });
    (endpoint, seen)
}

fn wait(a: &mut AddProject) {
    let start = std::time::Instant::now();
    while a.busy() || !a.poll() && a.listing.is_none() {
        assert!(start.elapsed() < std::time::Duration::from_secs(3), "request did not finish");
        std::thread::sleep(std::time::Duration::from_millis(4));
        a.poll();
    }
}

#[test]
fn adds_on_the_connected_host_from_its_own_listing() {
    let (endpoint, seen) = host("linux-box", "/home/me");
    let s = state(&endpoint, false);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    rt.frame(0.);
    rt.state.add_project.toggle(&rt.state.surfaces.client.clone(), Local::Same, None);
    wait(&mut rt.state.add_project);
    assert_eq!(seen.recv().unwrap(), ("/api/projects/browse".into(), r#"{"path":""}"#.into()));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "add-project").is_some() && find(&rt, "add-project-places").is_none());

    press(&mut rt, "add-project-folder//home/me/app");
    wait(&mut rt.state.add_project);
    assert_eq!(seen.recv().unwrap(), ("/api/projects/browse".into(), r#"{"path":"/home/me/app"}"#.into()));
    // The test host lists its root again; Add registers whatever this host listed.
    rt.invalidate();
    settle(&mut rt);
    press(&mut rt, "add-project-use");
    settle(&mut rt);
    rt.update(|_, tx| tx.focus("add-project-submit", true));
    rt.frame(0.);
    rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
    rt.frame(0.);
    wait(&mut rt.state.add_project);
    let (path, body) = seen.recv().unwrap();
    assert_eq!(path, "/api/projects/add");
    assert_eq!(body, r#"{"workspaceRoot":"/home/me"}"#);
    assert!(rt.state.add_project.notice.as_deref().is_some_and(|n| n.contains("linux-box")));
}

#[test]
fn this_computer_uses_its_own_host_and_never_submits_another_hosts_path() {
    let (remote, remote_seen) = host("linux-box", "/home/me");
    let (local, local_seen) = host("my-mac", "/Users/me");
    let connected = crate::desktop_surfaces::DesktopClient::new(&remote, "", "", None, None).unwrap();
    let mine = crate::desktop_surfaces::DesktopClient::new(&local, "", "", None, None).unwrap();
    let mut a = AddProject::default();
    a.toggle(&connected, Local::Available(mine), None);
    wait(&mut a);
    assert_eq!(remote_seen.recv().unwrap().0, "/api/projects/browse");
    assert_eq!(a.listing.as_ref().unwrap().1.machine, "linux-box");

    a.choose(&connected, Place::ThisComputer);
    assert!(a.listing.is_none() && a.selected().is_none(), "the other host's listing is gone");
    // Typing the Linux path while on this computer can't be added until this host lists it.
    a.path = TextEdit::new("/home/me");
    assert!(a.selected().is_none());
    wait(&mut a);
    assert_eq!(local_seen.recv().unwrap().0, "/api/projects/browse");
    assert_eq!(a.selected().unwrap().machine, "my-mac");
    a.submit(&connected);
    wait(&mut a);
    let (path, body) = local_seen.recv().unwrap();
    assert_eq!((path.as_str(), body.as_str()), ("/api/projects/add", r#"{"workspaceRoot":"/Users/me"}"#));
    assert!(remote_seen.try_recv().is_err(), "nothing went to the connected host");
    assert!(a.notice.as_deref().is_some_and(|n| n.contains("stays connected")));
}

#[test]
fn without_a_host_on_this_computer_it_says_what_is_available() {
    let (endpoint, _seen) = host("linux-box", "/home/me");
    let s = state(&endpoint, false);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    rt.frame(0.);
    let mut a = AddProject::default();
    a.toggle(&rt.state.surfaces.client.clone(), Local::Unavailable("No Tot host is installed on this computer.".into()), None);
    a.choose(&rt.state.surfaces.client.clone(), Place::ThisComputer);
    assert_eq!(a.place, Place::Connected, "an unavailable place can't be chosen");
    wait(&mut a);
    rt.state.add_project = a;
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "add-project-local-unavailable").is_none(), "no helper line about the missing local host");
    assert!(find(&rt, "add-project-place-local").is_none());
    press(&mut rt, "add-project-close");
    assert!(!rt.state.add_project.open, "Close dismisses the palette");
    settle(&mut rt);
    assert!(find(&rt, "add-project").is_none());
}

#[test]
fn the_sidebar_plus_opens_add_in_the_palette() {
    let s = state("http://127.0.0.1:1", false);
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "add-project-button");
    settle(&mut rt);
    assert!(rt.state.add_project.open && find(&rt, "add-project").is_some());
    // A tokenless loopback connection is this computer: one place, no chooser.
    assert!(matches!(rt.state.add_project.local, Local::Same));
}
