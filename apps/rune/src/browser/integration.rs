//! Real Chromium, real Rune controls, disposable browser profile. Run each
//! ignored case in its own process with a fresh TOT_RUNE_DEV_DIR.
use super::*;
use rune::{
    Env, Runtime,
    render::{OFFSCREEN_FORMAT, Offscreen, Renderer, write_png},
};
use std::time::Duration;

const WIDTH: u32 = 780;
const HEIGHT: u32 = 760;
type Surface = Runtime<Browser>;

fn surface(url: &str) -> Surface {
    let root = crate::development_directory().expect("provide a fresh TOT_RUNE_DEV_DIR");
    assert!(root.read_dir().unwrap().next().is_none(), "use an empty directory");
    let mut b = Browser::new();
    b.new_tab(url);
    b.engine = Some(crate::browser_engine::chromium::Engine::test_surface());
    b.apply_blocker(None);
    Runtime::new(
        b,
        |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
        (WIDTH as f32, HEIGHT as f32),
        Env::new(true, 1.),
    )
}

fn tick(rt: &mut Surface) {
    rt.state.poll_native_events(None);
    rt.state.poll_device_browser(true);
    rt.state.pump(true, None);
    rt.invalidate();
    rt.frame(1. / 60.);
    rt.state.present_drawn_frame(1.);
}

fn wait(rt: &mut Surface, what: &str, condition: impl Fn(&Surface) -> bool) {
    let start = Instant::now();
    // An empty profile downloads and verifies the engine before its first page.
    let timeout = if rt.state.opened.is_empty() {
        90
    } else if matches!(what, "review" | "installed action" | "NotAllowedError") {
        45
    } else {
        12
    };
    loop {
        tick(rt);
        let b = &rt.state;
        assert!(
            b.error.is_none() && b.extension_runtime.error.is_none(),
            "{what}: {:?} {:?}",
            b.error,
            b.extension_runtime.error
        );
        if condition(rt) {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(timeout),
            "{what}: {:?} {:?} {:?}",
            b.tab().map(|t| (&t.title, t.loading, &t.error)),
            b.notice,
            b.extension_runtime
                .actions
                .iter()
                .map(|a| (&a.name, a.enabled))
                .collect::<Vec<_>>()
        );
        std::thread::sleep(Duration::from_millis(12));
    }
    for _ in 0..12 {
        tick(rt);
    }
    eprintln!("{what} in {:?}", start.elapsed());
}

fn rect(rt: &Surface, key: &str) -> Option<[f32; 4]> {
    rt.elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key))
        .map(|e| e.rect)
}

fn press(rt: &mut Surface, x: f32, y: f32) {
    rt.pointer_move(x, y);
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    for _ in 0..12 {
        tick(rt);
    }
}

fn click(rt: &mut Surface, key: &str) {
    let [x, y, w, h] = rect(rt, key).unwrap_or_else(|| panic!("missing {key}"));
    assert!(
        x >= 0. && y >= 0. && w > 0. && h > 0. && x + w <= WIDTH as f32 && y + h <= HEIGHT as f32,
        "{key} out of bounds: {x} {y} {w} {h}"
    );
    press(rt, x + w / 2., y + h / 2.);
}

// The runtime caches its glyph atlas between frames, as does its renderer.
fn captures() -> impl FnMut(&mut Surface, &str) {
    let mut output = std::env::var_os("TOT_BROWSER_CAPTURES").map(|dir| {
        let path = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&path).unwrap();
        let gpu = rune::Gpu::headless();
        let renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
        let target = Offscreen::new(&gpu.device, WIDTH, HEIGHT);
        (path, gpu, renderer, target)
    });
    move |rt, name| {
        if let Some((path, gpu, renderer, target)) = &mut output {
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
            write_png(
                &path.join(format!("{name}.png")),
                WIDTH,
                HEIGHT,
                &target.read(&gpu.device),
            )
            .unwrap();
        }
    }
}

fn evaluate(rt: &mut Surface, script: &str) -> serde_json::Value {
    let reply = rt
        .state
        .engine
        .as_ref()
        .unwrap()
        .chromium
        .as_ref()
        .unwrap()
        .evaluate_test(rt.state.tab().unwrap().id, script);
    let start = Instant::now();
    loop {
        tick(rt);
        if let Ok(value) = reply.try_recv() {
            return value;
        }
        assert!(start.elapsed() < Duration::from_secs(4), "no page response");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn settle(rt: &mut Surface) {
    let start = Instant::now();
    wait(rt, "paint", |_| start.elapsed() > Duration::from_secs(2));
}

#[test]
#[ignore = "live Chrome Web Store and 1Password in an empty local profile"]
fn browser_store_workflow() {
    use crate::browser_extensions::ONE_PASSWORD as ID;
    let mut rt = surface(&format!("https://chromewebstore.google.com/detail/1password/{ID}"));
    wait(&mut rt, "listing", |rt| {
        rt.state
            .tab()
            .is_some_and(|t| !t.loading && t.title.contains("1Password"))
    });
    let mut capture = captures();
    settle(&mut rt);
    capture(&mut rt, "store");
    let competing = evaluate(
        &mut rt,
        r#"[...document.querySelectorAll('iframe[name="callout"], button.Bd8P3, button[jsname="oGfC5c"]')].filter(e=>e.getClientRects().length).map(e=>e.tagName+e.className)"#,
    );
    let position = evaluate(
        &mut rt,
        r#"(() => {
        const button = document.querySelector('.tot-store-action');
        if (button?.textContent !== 'Add to Tot') return null;
        button.click();
        const {x,y,width,height} = button.getBoundingClientRect();
        return [x + width/2, y + height/2];
    })()"#,
    );
    assert!(position.is_array(), "missing store action");
    point(&mut rt, 14., 110.);
    settle(&mut rt);
    assert!(rt.state.panel.is_none(), "scripted click opened a review");
    point(
        &mut rt,
        position[0].as_f64().unwrap() as f32,
        position[1].as_f64().unwrap() as f32,
    );
    wait(&mut rt, "review", |rt| rect(rt, "extension-approve").is_some());
    capture(&mut rt, "review");
    click(&mut rt, "extension-approve");
    wait(&mut rt, "installed action", |rt| {
        rt.state
            .extension_runtime
            .actions
            .iter()
            .any(|a| a.ext_id == ID && a.popup.is_none() && a.enabled)
            && !rt.state.tab().unwrap().loading
    });
    assert!(rt.state.panel.is_none(), "installation must return to the listing");
    click(&mut rt, &format!("extension-pinned-{ID}"));
    wait(&mut rt, "setup page", |rt| {
        rt.state
            .tab()
            .is_some_and(|t| t.extension_page && !t.loading && t.committed)
    });
    assert!(!rt.state.tab().unwrap().shareable());
    settle(&mut rt);
    capture(&mut rt, "onboarding");
    press(&mut rt, 141., 498.);
    settle(&mut rt);
    capture(&mut rt, "continue");
    press(&mut rt, 606., 348.);
    wait(&mut rt, "sign-in redirect", |rt| {
        rt.state.tab().is_some_and(|t| {
            !t.loading && t.error.is_none() && t.url.split('?').next() == Some("https://my.1password.com/signin")
        })
    });
    assert!(!rt.state.tab().unwrap().shareable());
    assert!(
        !rt.state
            .library
            .recent
            .iter()
            .any(|p| p.url.contains("my.1password.com"))
    );
    settle(&mut rt);
    assert_eq!(
        evaluate(
            &mut rt,
            "!!document.querySelector('input[type=email],input[autocomplete=username],input[name=email]')?.getClientRects().length"
        ),
        true
    );
    // Replay only the native close notification, without scripting a privileged
    // extension page or supplying credentials to the sign-in page.
    let login = rt.state.tab().unwrap().id;
    let opener = rt.state.tab().unwrap().opener.unwrap();
    rt.state.apply(Event::CloseTab { id: login });
    assert_eq!(rt.state.tab().unwrap().id, opener);
    wait(&mut rt, "dismiss", |rt| rt.state.tabs.len() == 1);
    let site = sites();
    rt.state.navigate(&format!("{site}/login"));
    ready(&mut rt, "Test login");
    settle(&mut rt);
    point(&mut rt, 180., 140.);
    settle(&mut rt);
    capture(&mut rt, "login-user");
    point(&mut rt, 180., 225.);
    settle(&mut rt);
    capture(&mut rt, "login-password");
    assert_eq!(evaluate(&mut rt, "document.activeElement.type"), "password");
    click(&mut rt, "browser-extensions");
    click(&mut rt, "extensions-manage");
    capture(&mut rt, "manager");
    click(&mut rt, &format!("extension-details-{ID}"));
    capture(&mut rt, "details");
    click(&mut rt, &format!("extension-remove-{ID}"));
    capture(&mut rt, "remove");
    click(&mut rt, "extension-keep");
    assert_eq!(rt.state.extension_runtime.snapshot.installed.len(), 1);
    click(&mut rt, &format!("extension-remove-{ID}"));
    click(&mut rt, "extension-confirm-remove");
    wait(&mut rt, "removed", |rt| {
        rt.state.extension_runtime.snapshot.installed.is_empty()
    });
    rt.state.send(Cmd::Shutdown);
    assert_eq!(competing, serde_json::json!([]));
}

// Separate origins exercise a provider redirect, a POST callback and a site
// session without a live account or any access to the user's browser data.
fn sites() -> String {
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };
    let app = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let provider = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let origin = format!("http://{}", app.local_addr().unwrap());
    let identity = format!("http://{}", provider.local_addr().unwrap());
    for listener in [app, provider] {
        let (origin, identity) = (origin.clone(), identity.clone());
        std::thread::spawn(move || {
            for mut socket in listener.incoming().flatten() {
                let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
                let headers: Vec<_> = BufReader::new(&socket)
                    .lines()
                    .map_while(Result::ok)
                    .take_while(|line| !line.is_empty())
                    .collect();
                let Some(first) = headers.first() else { continue };
                let path = first.split_whitespace().nth(1).unwrap_or("/");
                let session = headers
                    .iter()
                    .any(|h| h.to_lowercase().starts_with("cookie: ") && h.contains("fixture=ok"));
                let mut status = "200 OK";
                let mut extra = String::new();
                let body = match path {
                    "/" => format!(r#"<title>Ready</title>
                        <link rel="icon" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOw7fxFEmIY1TCqYfhqAABuM8AQ8lXkcgAAAABJRU5ErkJggg==">
                        <a href="/start" style="display:block;height:55px">Sign in</a>
                        <button style="width:240px;height:55px" onclick="window.open('/start','provider')">Open sign-in</button>
                        <p>Apricot apricot apricot</p>
                        <script>const channel = new BroadcastChannel('login');
                        channel.onmessage = () => document.title='Session restored';
                        window.onmessage = e => {{ if(e.origin===location.origin && e.data==='done') document.title='Opener restored' }}</script>
                        <a href="{identity}/next" style="display:block;height:60px">Next page</a>"#),
                    "/start" => {
                        status = "302 Found";
                        extra = format!("Location: {identity}/authorize\r\n");
                        String::new()
                    }
                    "/authorize" => format!(r#"<title>Provider</title><form method="post" action="{origin}/callback">
                        <button style="width:240px;height:55px">Accept</button></form>"#),
                    "/callback" if first.starts_with("POST ") => {
                        status = "303 See Other";
                        extra = format!("Set-Cookie: fixture=ok; HttpOnly; Path=/; SameSite=Lax\r\nLocation: {origin}/complete\r\n");
                        String::new()
                    }
                    "/complete" if session => r#"<title>Signed in</title>
                        <button style="width:240px;height:55px" onclick="new BroadcastChannel('login').postMessage('done');window.close()">Return</button>"#.into(),
                    "/auth" if headers.iter().any(|h| h.eq_ignore_ascii_case("Authorization: Basic dGVzdDp0ZXN0")) =>
                        "<title>Verified</title>Verified".into(),
                    "/auth" | "/cancel" => {
                        status = "401 Unauthorized";
                        extra = "WWW-Authenticate: Basic realm=\"Test fixture\"\r\n".into();
                        "<title>Denied</title>Denied".into()
                    }
                    "/key" => r#"<title>Passkey fixture</title>
                        <button style="width:240px;height:55px" onclick="request()">Use a passkey</button>
                        <button style="display:block;width:240px;height:55px" onclick="document.title='Alternative'">Other method</button>
                        <script>
                        async function request(){
                          document.title = 'Waiting';
                          try {
                            await navigator.credentials.get({
                              publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)),
                                userVerification:'required',
                                allowCredentials:[{type:'public-key', id:crypto.getRandomValues(new Uint8Array(64)),
                                  transports:['hybrid','usb']}] },
                              signal: AbortSignal.timeout(30000)
                            });
                            document.title='Unexpected credential';
                          } catch(e) { document.title = e.name }
                        }
                        </script>"#.into(),
                    "/login" => r#"<title>Test login</title>
                        <style>body{margin:40px;font:16px system-ui;background:#fafafa;color:#18181b}
                        h1{height:42px;margin:0 0 20px}label{display:block;height:24px}
                        input{display:block;width:350px;height:44px;padding:0 12px;border-radius:8px;border:1px solid #ccc;margin-bottom:16px}
                        button{background:#1860db;border:none;border-radius:8px;color:white;padding:12px 20px}</style>
                        <form method="post" action="/unused">
                        <h1>Sign in</h1><label for="username">Email address</label>
                        <input id="username" name="username" type="email" autocomplete="username">
                        <label for="password">Password</label>
                        <input id="password" name="password" type="password" autocomplete="current-password">
                        <button>Sign in</button></form>"#.into(),
                    "/preview" => r#"<title>Preview fixture</title>
                        <script>
                        window.systemDark = matchMedia("(prefers-color-scheme: dark)");
                        window.systemDark.onchange = e => window.lastDark = e.matches;
                        </script>
                        <style>body { background: gold }
                        @media (prefers-color-scheme: dark) { body { background: black } }
                        @media (prefers-color-scheme: light) { body { background: white } }</style>
                        <button id="change" onclick="document.body.style.background='purple';setTimeout(()=>document.querySelector('p').textContent='Updated page',200)">Change</button>
                        <button id="ask" onclick="document.title=prompt('Fixture detail','secret')??'Dismissed'">Ask</button>
                        <p>Initial page</p>"#.into(),
                    "/editor" => {
                        extra = "Set-Cookie: fixture=ok; HttpOnly; Path=/; SameSite=Lax\r\n".into();
                        r#"<title>Editor</title>
                            <input id="draft" style="width:300px;height:56px" oninput="document.title=this.value">
                            <script>window.blurs = 0; window.onblur = () => window.blurs++;</script>"#.into()
                    }
                    // Only a tab in the same local browser session sees results.
                    "/search?q=first" | "/search?q=second" if session => format!(
                        r#"<title>Results</title><h1>Result for {}</h1>
                           <input id="task" oninput="document.title=this.value">"#,
                        path.strip_prefix("/search?q=").unwrap()),
                    "/agent" => r#"<title>Agent fixture</title>
                        <button id="background" onclick="document.title='Worked in background'">Background</button>
                        <button id="question" onclick="document.title=confirm('Fixture detail')?'Approved':'Declined'">Ask</button>
                        <button id="finish" onclick="document.title='Finished'">Finish</button>
                        <button id="key" onclick="checkKey()">Passkey</button>
                        <input id="task" oninput="document.title=this.value">
                        <script>
                        async function checkKey() {
                          try {
                            await navigator.credentials.get({
                              publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32))},
                              signal:AbortSignal.timeout(2500)
                            });
                            document.title='Unexpected credential';
                          } catch(e) { document.title=e.name }
                        }
                        </script>"#.into(),
                    "/next" => "<title>Next page</title>Next page".into(),
                    _ => { status = "404 Not Found"; String::new() }
                };
                let _ = write!(
                    socket,
                    "HTTP/1.1 {status}\r\n{extra}Content-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
            }
        });
    }
    origin
}

fn ready(rt: &mut Surface, title: &str) {
    wait(rt, title, |rt| {
        rt.state
            .tab()
            .is_some_and(|t| t.title == title && t.committed && !t.loading && t.error.is_none())
    });
}

fn point(rt: &mut Surface, x: f32, y: f32) {
    // CEF can publish the title before the first frame of the new document.
    let start = Instant::now();
    wait(rt, "layout", |rt| {
        let Some([_, _, w, h]) = rect(rt, "browser-viewport") else { return false; };
        start.elapsed() > Duration::from_millis(220)
            && rt.state.engine.as_ref().and_then(|e| e.chromium_surface(rt.state.tab()?.id))
                .and_then(|s| s.latest()).is_some_and(|f| f.size == [w.round() as u32, h.round() as u32])
    });
    let [left, top, ..] = rect(rt, "browser-viewport").unwrap();
    press(rt, left + x, top + y);
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "click Cancel or press Escape on the Mac passkey chooser in a disposable profile"]
fn browser_passkey_workflow() {
    let site = sites();
    let mut surface = surface(&format!("{site}/"));
    let rt = &mut surface;
    ready(rt, "Ready");
    rt.state
        .navigate(&format!("{}/key", site.replace("127.0.0.1", "localhost")));
    ready(rt, "Passkey fixture");
    point(rt, 75., 32.);
    ready(rt, "NotAllowedError");
    if rect(rt, "browser-site-dismiss").is_some() {
        wait(rt, "passkey notice", |rt| {
            rt.state
                .engine
                .as_ref()
                .unwrap()
                .chromium
                .as_ref()
                .unwrap()
                .prompt(rt.state.tab().unwrap().id)
                .is_some_and(|p| p.armed)
        });
        click(rt, "browser-site-dismiss");
    }
    point(rt, 75., 92.);
    ready(rt, "Alternative");
    rt.state.send(Cmd::Shutdown);
}

#[test]
#[ignore = "real Chromium with two loopback origins in an empty local profile"]
fn browser_redirect_workflow() {
    let site = sites();
    let mut rt = surface(&format!("{site}/"));
    ready(&mut rt, "Ready");
    let opener = rt.state.tab().unwrap().id;
    rt.state.privatize_sign_in(opener);
    tick(&mut rt);
    point(&mut rt, 60., 24.);
    ready(&mut rt, "Provider");
    assert!(!rt.state.tab().unwrap().url.starts_with(&site));
    point(&mut rt, 60., 24.);
    ready(&mut rt, "Signed in");
    assert_eq!(rt.state.address.text, format!("{site}/complete"));
    assert!(
        rt.state.current_page().is_none(),
        "a private callback cannot be bookmarked"
    );
    rt.state.navigate(&format!("{site}/"));
    ready(&mut rt, "Ready");
    point(&mut rt, 60., 88.);
    ready(&mut rt, "Provider");
    assert_eq!(rt.state.tab().unwrap().opener, Some(opener));
    assert!(!rt.state.tab().unwrap().shareable());
    point(&mut rt, 60., 24.);
    ready(&mut rt, "Signed in");
    eprintln!(
        "native window.opener available {:?}",
        evaluate(&mut rt, "window.opener !== null")
    );
    point(&mut rt, 60., 24.);
    wait(&mut rt, "return signal", |rt| {
        rt.state
            .tabs
            .iter()
            .any(|t| t.id == opener && t.title == "Session restored")
    });
    if rt.state.tabs.len() == 2 {
        click(&mut rt, "browser-return-to-opener");
    }
    ready(&mut rt, "Session restored");
    assert_eq!(rt.state.tab().unwrap().id, opener);
    assert!(!rt.state.tab().unwrap().shareable());
    assert_eq!(rt.state.tabs.len(), 1);
    assert!(
        !rt.state
            .library
            .recent
            .iter()
            .any(|p| p.url.ends_with("/complete") || p.url.ends_with("/authorize"))
    );
    rt.state.navigate(&format!("{site}/cancel"));
    wait(&mut rt, "cancel challenge", |rt| {
        rt.state
            .engine
            .as_ref()
            .unwrap()
            .chromium
            .as_ref()
            .unwrap()
            .prompt(opener)
            .is_some_and(|p| p.armed)
    });
    click(&mut rt, "browser-site-cancel");
    ready(&mut rt, "Denied");
    rt.state.navigate(&format!("{site}/auth"));
    wait(&mut rt, "sign-in challenge", |rt| {
        rt.state
            .engine
            .as_ref()
            .unwrap()
            .chromium
            .as_ref()
            .unwrap()
            .prompt(opener)
            .is_some_and(|p| p.armed)
    });
    click(&mut rt, "browser-prompt-input");
    rt.paste("test");
    click(&mut rt, "browser-auth-password");
    rt.paste("test");
    click(&mut rt, "browser-site-accept");
    ready(&mut rt, "Verified");
    rt.state.send(Cmd::Shutdown);
}

fn right_click(rt: &mut Surface, x: f32, y: f32) {
    let [left, top, ..] = rect(rt, "browser-viewport").unwrap();
    let (x, y) = (x + left, y + top);
    rt.pointer_move(x, y);
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    wait(rt, "page menu", |rt| rect(rt, "browser-context-menu").is_some());
}

#[test]
#[ignore = "real Chromium navigation, context menu and find in a disposable profile"]
fn browser_controls_workflow() {
    let site = sites();
    let mut rt = surface(&format!("{site}/"));
    let mut capture = captures();
    let clipboard = rune::clipboard::memory();
    rt.use_clipboard(&clipboard);
    ready(&mut rt, "Ready");
    settle(&mut rt);
    wait(&mut rt, "site icon", |rt| rt.state.tab().unwrap().favicon.is_some());
    let viewport = rect(&rt, "browser-viewport").unwrap();
    click(&mut rt, ADDRESS_KEY);
    rt.paste("127.0.");
    wait(&mut rt, "address suggestion", |rt| rect(rt, "browser-suggestion-0").is_some());
    assert_eq!(rect(&rt, "browser-viewport"), Some(viewport));
    capture(&mut rt, "suggestions");
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    tick(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("browser-viewport"));
    assert_eq!(rt.state.address.text, format!("{site}/"));
    let [x, y, ..] = viewport;
    let mods = rune::Mods { cmd: true, ctrl: cfg!(target_os = "linux"), ..Default::default() };
    rt.wheel_event(rune::WheelEvent::new(0., 120.).at(x + 60., y + 30.).mods(mods).notch(true));
    tick(&mut rt);
    assert_eq!(rt.state.tab().unwrap().zoom, controls::DEFAULT_ZOOM + 1);
    rt.magnify_event(rune::MagnifyEvent::new(-0.2).at(x + 60., y + 30.));
    tick(&mut rt);
    assert_eq!(rt.state.tab().unwrap().zoom, controls::DEFAULT_ZOOM);
    right_click(&mut rt, 55., 24.);
    capture(&mut rt, "link");
    click(&mut rt, "browser-context-open-link");
    wait(&mut rt, "background tab", |rt| {
        rt.state.tabs.len() == 2 && rt.state.tabs[1].title == "Provider"
    });
    assert_eq!(rt.state.active, 0);
    rt.state.close_tab(1);
    right_click(&mut rt, 55., 24.);
    click(&mut rt, "browser-context-copy-link");
    assert_eq!(clipboard.text().unwrap().as_str(), format!("{site}/start"));
    click(&mut rt, "browser-more");
    click(&mut rt, "browser-menu-find");
    click(&mut rt, "browser-find-field");
    rt.paste("apricot");
    wait(&mut rt, "first match", |rt| rt.state.find_matches == Some((1, 3)));
    click(&mut rt, "browser-find-next");
    wait(&mut rt, "next match", |rt| rt.state.find_matches == Some((2, 3)));
    capture(&mut rt, "find");
    click(&mut rt, "browser-find-prev");
    wait(&mut rt, "previous match", |rt| rt.state.find_matches == Some((1, 3)));
    click(&mut rt, "browser-panel-close");
    assert!(rt.state.panel.is_none());
    point(&mut rt, 60., 24.);
    ready(&mut rt, "Provider");
    click(&mut rt, "browser-back");
    ready(&mut rt, "Ready");
    click(&mut rt, "browser-forward");
    ready(&mut rt, "Provider");
    let [x, y, ..] = rect(&rt, "browser-viewport").unwrap();
    rt.button_down(x + 40., y + 30., rune::PointerButton::Back);
    rt.button_up(x + 40., y + 30., rune::PointerButton::Back);
    ready(&mut rt, "Ready");
    rt.button_down(x + 40., y + 30., rune::PointerButton::Forward);
    rt.button_up(x + 40., y + 30., rune::PointerButton::Forward);
    ready(&mut rt, "Provider");
    #[cfg(target_os = "linux")]
    {
        let mods = rune::Mods { alt: true, ..Default::default() };
        rt.key(KeyEvent { key: Key::Left, mods });
        ready(&mut rt, "Ready");
        rt.key(KeyEvent { key: Key::Right, mods });
        ready(&mut rt, "Provider");
    }
    rt.state.send(Cmd::Shutdown);
}

#[test]
#[ignore = "real Tot Browse action while the chat composer owns focus"]
fn browser_hidden_tabs_workflow() {
    use serde_json::{Value, json};
    let root = crate::development_directory().expect("provide a fresh TOT_RUNE_DEV_DIR");
    assert!(root.read_dir().unwrap().next().is_none());
    let mut rt = crate::work_area_tests::app(1400.);
    rt.state.browser.engine = Some(crate::browser_engine::chromium::Engine::test_surface());
    rt.state.browser.apply_blocker(None);
    rt.poll = Some(crate::poll);
    rt.update(|_, tx| tx.focus("message", false));
    rt.frame(0.);
    rt.paste("draft");
    let (session, outgoing) = device_channel::Session::fixture();
    let site = sites();
    rt.state.browser.device_command(&session, &json!({
        "type":"open", "threadId":"thread", "tabId":"work", "url":format!("{site}/agent")
    }), true);
    let attached: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
    let tick = |rt: &mut Runtime<crate::State>, deadline: Instant| {
        rt.frame(1. / 60.);
        rt.state.browser.present_drawn_frame(1.);
        assert!(!rt.state.work_area && !rt.state.browser.route_visible && rt.state.browser.shown.get().is_none());
        assert_eq!(rt.presented_focus_key(), Some("message"));
        assert!(Instant::now() < deadline, "hidden tab timed out");
        std::thread::sleep(Duration::from_millis(8));
    };
    let cold = Instant::now() + Duration::from_secs(90);
    while !rt.state.browser.tab().is_some_and(|t| t.title == "Agent fixture" && t.committed && !t.loading) {
        tick(&mut rt, cold);
    }
    rt.state.browser.device_command(&session, &json!({
        "type":"manage-tabs", "operation":"list", "requestId":"list"
    }), true);
    let list: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
    assert_eq!(list["result"]["tabs"][0]["selected"], false);
    rt.state.browser.device_command(&session, &json!({
        "type":"manage-tabs", "operation":"action", "action":"type", "requestId":"type",
        "binding":{"threadId":"thread","tabId":"work"}, "localTabId":attached["localTabId"],
        "input":{"selector":"#task","text":"background","clear":true}
    }), true);
    rt.paste(" intact");
    let deadline = Instant::now() + Duration::from_secs(12);
    let reply: Value = loop {
        tick(&mut rt, deadline);
        if let Ok(raw) = outgoing.try_recv() { break serde_json::from_str(&raw).unwrap(); }
    };
    assert_eq!(reply["result"]["status"], "acted", "{reply}");
    while rt.state.browser.tab().unwrap().title != "background" { tick(&mut rt, deadline); }
    rt.state.browser.device_command(&session, &json!({"type":"close","threadId":"thread","tabId":"work"}), true);
    tick(&mut rt, deadline);
    assert!(rt.state.browser.tabs.is_empty());
    assert_eq!(rt.state.editor.text, "draft intact");
    rt.state.browser.send(Cmd::Shutdown);
}

#[test]
#[ignore = "real concurrent Tot Browse input with a focused foreground editor"]
fn browser_background_tabs_workflow() {
    use serde_json::{Value, json};
    let site = sites();
    let mut rt = surface(&format!("{site}/editor"));
    ready(&mut rt, "Editor");
    point(&mut rt, 50., 30.);
    let type_key = |rt: &mut Surface, text: &str| {
        rt.key(KeyEvent { key: Key::Text(text.into()), mods: Default::default() });
    };
    type_key(&mut rt, "a");
    ready(&mut rt, "a");
    assert_eq!(evaluate(&mut rt, "window.blurs=0; document.hasFocus()"), true);
    let foreground = rt.state.tab().unwrap().id;
    let (session, outgoing) = device_channel::Session::fixture();
    let mut bindings = vec![];
    for name in ["first", "second"] {
        let key = json!({"threadId":name, "tabId":"work"});
        rt.state.device_command(&session, &json!({
            "type":"open", "threadId":name, "tabId":"work", "url":format!("{site}/search?q={name}")
        }), true);
        let attached: Value = serde_json::from_str(&outgoing.try_recv().unwrap()).unwrap();
        assert_eq!(attached["type"], "attached");
        bindings.push((key, attached["localTabId"].clone()));
    }
    wait(&mut rt, "both local searches", |rt| rt.state.tabs.len() == 3 &&
        rt.state.tabs[1..].iter().all(|t| t.title == "Results" && t.committed && !t.loading));
    for action in ["snapshot", "type"] {
        for (key, id) in &bindings {
            let input = if action == "snapshot" { json!({}) }
                else { json!({"selector":"#task","text":key["threadId"],"clear":true}) };
            rt.state.device_command(&session, &json!({
                "type":"manage-tabs", "operation":"action", "action":action, "input":input,
                "requestId":key["threadId"], "binding":key, "localTabId":id
            }), true);
        }
        if action == "type" { type_key(&mut rt, "b"); }
        let mut replies = HashSet::new();
        let start = Instant::now();
        while replies.len() < 2 {
            tick(&mut rt);
            assert_eq!(rt.state.tab().unwrap().id, foreground);
            assert_eq!(rt.presented_focus_key(), Some("browser-viewport"));
            assert!(!rt.state.take_device_reveal());
            for raw in outgoing.try_iter() {
                let reply: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(reply["result"]["status"], "acted", "{reply}");
                assert!(reply["result"]["data"]["browserError"].is_null(), "{reply}");
                let name = reply["requestId"].as_str().unwrap();
                if action == "snapshot" {
                    let data = &reply["result"]["data"];
                    assert_eq!(data["automation"], "tot-browse");
                    assert!(data["accessibilityTree"].as_str().unwrap().contains(&format!("Result for {name}")));
                }
                replies.insert(name.to_owned());
            }
            assert!(start.elapsed() < Duration::from_secs(15), "missing {action} replies");
            std::thread::sleep(Duration::from_millis(4));
        }
        eprintln!("Two concurrent {action} replies in {:?}", start.elapsed());
    }
    wait(&mut rt, "separate input targets", |rt| rt.state.tabs[1].title == "first" && rt.state.tabs[2].title == "second");
    assert_eq!(evaluate(&mut rt, "[document.hasFocus(),document.activeElement.value,window.blurs]"), json!([true,"ab",0]));
    assert!(rt.state.library.recent.iter().all(|p| !p.url.contains("/search?")));
    click(&mut rt, ADDRESS_KEY);
    rt.paste("still typing");
    tick(&mut rt);
    for (key, _) in bindings {
        rt.state.device_command(&session, &json!({"type":"close","threadId":key["threadId"],"tabId":"work"}), true);
    }
    tick(&mut rt);
    assert_eq!(rt.state.tabs.len(), 1);
    assert!(!rt.state.has_closed_page());
    assert_eq!(rt.presented_focus_key(), Some(ADDRESS_KEY));
    assert_eq!(rt.state.address.text, "still typing");
    rt.state.send(Cmd::Shutdown);
}

#[test]
#[ignore = "real Tot Browse actions and human handoff on a disposable Chromium tab"]
fn browser_agent_workflow() {
    use serde_json::{Value, json};
    // WebAuthn rejects an IP address as an RP ID before it reaches the browser gate.
    let site = sites().replace("127.0.0.1", "localhost");
    let mut rt = surface(&format!("{site}/"));
    ready(&mut rt, "Ready");
    let (session, outgoing) = device_channel::Session::fixture();
    let receive = |rt: &mut Surface| -> Value {
        let start = Instant::now();
        loop {
            tick(rt);
            if let Ok(message) = outgoing.try_recv() {
                return serde_json::from_str(&message).unwrap();
            }
            assert!(start.elapsed() < Duration::from_secs(10), "agent got no response");
            std::thread::sleep(Duration::from_millis(12));
        }
    };
    rt.state.device_command(
        &session,
        &json!({"type":"open", "threadId":"thread","tabId":"agent","url":format!("{site}/agent")}),
        true,
    );
    let attached = receive(&mut rt);
    assert_eq!(attached["type"], "attached");
    let action = |rt: &mut Surface, action: &str, input: Value| -> Value {
        rt.state.device_command(&session, &json!({"type":"manage-tabs","operation":"action","action":action,
            "localTabId":attached["localTabId"],"binding":{"threadId":"thread","tabId":"agent"},"requestId":"action","input":input}),true);
        receive(rt)["result"].clone()
    };
    wait(&mut rt, "agent page", |rt| {
        rt.state
            .tabs
            .get(1)
            .is_some_and(|t| t.title == "Agent fixture" && !t.loading)
    });
    assert_eq!(rt.state.active, 0);
    assert_eq!(
        action(&mut rt, "snapshot", json!({}))["data"]["automation"],
        "tot-browse"
    );
    assert_eq!(rt.state.active, 0);
    assert_eq!(
        action(&mut rt, "click", json!({"selector":"#background"}))["status"],
        "acted"
    );
    wait(&mut rt, "background action", |rt| {
        rt.state.tabs[1].title == "Worked in background"
    });
    assert_eq!(rt.state.active, 0);
    rt.state.select(1);
    settle(&mut rt);
    action(&mut rt, "click", json!({"selector":"#question"}));
    wait(&mut rt, "human needed", |rt| {
        rt.state
            .engine
            .as_ref()
            .unwrap()
            .chromium
            .as_ref()
            .unwrap()
            .human_step(rt.state.tabs[1].id)
            .is_some()
    });
    let blocked = action(&mut rt, "snapshot", json!({"includeImage":true}));
    assert!(
        blocked["data"]["browserError"]
            .as_str()
            .is_some_and(|s| s.contains("take control")),
        "{blocked}"
    );
    assert!(blocked["data"]["image"].is_null() && !blocked.to_string().contains("Fixture detail"));
    wait(&mut rt, "handoff", |rt| rect(rt, "browser-device-control").is_some());
    assert!(rect(&rt, "browser-site-accept").is_none());
    click(&mut rt, "browser-device-control");
    wait(&mut rt, "user decision", |rt| {
        rt.state
            .engine
            .as_ref()
            .unwrap()
            .chromium
            .as_ref()
            .unwrap()
            .prompt(rt.state.tab().unwrap().id)
            .is_some_and(|p| p.armed)
    });
    click(&mut rt, "browser-site-accept");
    ready(&mut rt, "Approved");
    assert_eq!(action(&mut rt, "click", json!({"selector":"#finish"}))["error"], "busy");
    click(&mut rt, "browser-device-control");
    assert_eq!(action(&mut rt, "snapshot", json!({}))["data"]["title"], "Approved");
    assert_eq!(
        action(&mut rt, "click", json!({"selector":"#finish"}))["status"],
        "acted"
    );
    ready(&mut rt, "Finished");
    assert_eq!(rt.state.tabs.len(), 2);
    // The bundled Mac engine refuses immediately. On stock engines the
    // authenticator can remain inaccessible until the caller's abort signal.
    action(&mut rt, "click", json!({"selector":"#key"}));
    wait(&mut rt, "agent credential refusal", |rt| {
        rt.state.tab().is_some_and(|t| t.title.ends_with("Error") || t.title == "Unexpected credential")
    });
    let result = rt.state.tab().unwrap().title.as_str();
    #[cfg(target_os = "macos")]
    if browser_pane::installer::MAC_BROWSER_TEAM.is_some() {
        assert_eq!(result, "NotAllowedError");
    }
    assert!(matches!(result, "NotAllowedError" | "TimeoutError"), "{result}");
    let after = action(&mut rt, "snapshot", json!({}));
    if after["data"]["browserError"].is_string() {
        assert!(after["data"]["browserError"].as_str().unwrap().contains("take control"));
        click(&mut rt, "browser-device-control");
        wait(&mut rt, "passkey notice", |rt| {
            rt.state.engine.as_ref().unwrap().chromium.as_ref().unwrap()
                .prompt(rt.state.tab().unwrap().id).is_some_and(|p| p.armed)
        });
        click(&mut rt, "browser-site-dismiss");
        click(&mut rt, "browser-device-control");
        assert!(action(&mut rt, "snapshot", json!({}))["data"]["browserError"].is_null());
    }
    let outcome = action(&mut rt, "click", json!({"selector":"#finish"}));
    assert_eq!(outcome["status"], "acted", "{outcome}");
    ready(&mut rt, "Finished");
    rt.state.send(Cmd::Shutdown);
}

/// Checks rendering and input for a verified MV3 content script, not a vault
/// provider. The only fields and test values are owned by the loopback fixture.
#[test]
#[ignore = "real Chromium content-script overlay in an empty local profile"]
fn browser_inline_workflow() {
    use ::browser_extensions::manager::ExtensionManager;
    let site = sites();
    let mut rt = surface(&format!("{site}/login"));
    let root = crate::development_directory().unwrap();
    let folder = root.join("inline-fixture");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(
        folder.join("manifest.json"),
        r#"{
        "manifest_version":3,"name":"Inline test fixture","version":"1.0",
        "content_scripts":[{"matches":["http://127.0.0.1/*"],"js":["inline.js"],"run_at":"document_idle"}]
    }"#,
    )
    .unwrap();
    std::fs::write(folder.join("inline.js"), r#"
        if (location.pathname === "/login") {
          const user = document.getElementById("username");
          const field = document.getElementById("password");
          const overlay = document.createElement("div");
          const button = document.createElement("button");
          button.textContent = "Use test login";
          button.style.cssText = "height:44px;width:250px;background:#212733;color:white;border:none;border-radius:9px";
          overlay.attachShadow({mode:"closed"}).append(button);
          user.onfocus = field.onfocus = event => {
            const rect = event.target.getBoundingClientRect();
            overlay.style.cssText = "position:fixed;z-index:100;left:"+rect.left+"px;top:"+(rect.bottom+3)+"px";
            document.body.append(overlay);
            document.title = "Suggestion";
          };
          button.onclick = () => {
            user.value = "fixture@example.invalid";
            field.value = "test-only";
            overlay.remove();
            document.title = "Fields filled";
          };
          document.title = "Extension ready";
        }
    "#).unwrap();
    let manager = ExtensionManager::in_user_data(&root).unwrap();
    let stage = manager.stage_folder_install(&folder, &[]).unwrap();
    let token = stage.review.token.clone();
    let swap = manager.approve_staged(stage, &token).unwrap();
    let spec = manager.verify_enabled_for_startup(&[swap.record]).specs.pop().unwrap();
    rt.state
        .engine
        .as_ref()
        .unwrap()
        .chromium
        .as_ref()
        .unwrap()
        .add_test_extension(spec.into());
    ready(&mut rt, "Extension ready");
    rt.state.privatize_sign_in(rt.state.tab().unwrap().id);
    point(&mut rt, 160., 140.);
    ready(&mut rt, "Suggestion");
    let mut capture = captures();
    capture(&mut rt, "inline");
    point(&mut rt, 150., 198.);
    ready(&mut rt, "Fields filled");
    assert_eq!(
        evaluate(
            &mut rt,
            r#"document.getElementById("username").value === "fixture@example.invalid" &&
        document.getElementById("password").value === "test-only""#
        ),
        true
    );
    assert!(!rt.state.tab().unwrap().shareable());
    rt.state.send(Cmd::Shutdown);
}

#[test]
#[ignore = "real Chromium preview actions on two disposable tabs"]
fn browser_preview_controls_workflow() {
    use serde_json::{Value, json};
    let site = sites();
    let mut rt = surface(&format!("{site}/"));
    ready(&mut rt, "Ready");
    let scheme = "matchMedia('(prefers-color-scheme: dark)').matches";
    let original = evaluate(&mut rt, scheme);
    let (session, outgoing) = device_channel::Session::fixture();
    let receive = |rt: &mut Surface| -> Value {
        let start = Instant::now();
        loop {
            tick(rt);
            if let Ok(message) = outgoing.try_recv() {
                return serde_json::from_str(&message).unwrap();
            }
            assert!(start.elapsed() < Duration::from_secs(12), "preview action got no response");
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    rt.state.device_command(&session, &json!({"type":"open", "threadId":"thread","tabId":"preview",
        "url":format!("{site}/preview")}),true);
    let attached = receive(&mut rt);
    assert_eq!(attached["type"], "attached");
    let ticket = uuid::Uuid::new_v4().to_string();
    let action = |rt: &mut Surface, name: &str, input: Value| -> Value {
        rt.state.device_command(&session, &json!({"type":"manage-tabs","operation":"action","action":name,
            "localTabId":attached["localTabId"],"binding":{"threadId":"thread","tabId":"preview"},
            "recordingId":ticket,"controlRevision":0,"requestId":name,"input":input}),true);
        let reply = receive(rt);
        assert_eq!(reply["requestId"], name, "{reply}");
        reply["result"].clone()
    };
    wait(&mut rt, "background preview", |rt| rt.state.tabs[1].committed && !rt.state.tabs[1].loading);
    let sized = action(&mut rt,"resize",json!({"mode":"preset","preset":"iphone-12-pro"}));
    assert_eq!(sized["data"]["viewport"],json!({"width":390,"height":844}),"{sized}");
    let screen = action(&mut rt,"snapshot",json!({}));
    assert_eq!(screen["data"]["layoutViewport"]["widthCssPx"],390,"{screen}");
    let response = action(&mut rt,"set_appearance",json!({"colorScheme":"light"}));
    assert_eq!(response["data"]["colorScheme"], "light", "{response}");
    assert_eq!(rt.state.active, 0);
    assert_eq!(evaluate(&mut rt, scheme), original);
    rt.state.select(1);
    ready(&mut rt, "Preview fixture");
    assert_eq!(evaluate(&mut rt, "innerWidth"),390);
    assert_eq!(evaluate(&mut rt, scheme),false);
    assert_eq!(evaluate(&mut rt, "systemDark.matches"), false);
    assert_eq!(evaluate(&mut rt,"getComputedStyle(document.body).backgroundColor"),"rgb(255, 255, 255)");
    assert_eq!(action(&mut rt,"set_appearance",json!({"colorScheme":"dark"}))["data"]["colorScheme"],"dark");
    assert_eq!(evaluate(&mut rt, scheme),true);
    assert_eq!(evaluate(&mut rt, "systemDark.matches && lastDark"), true);
    assert_eq!(evaluate(&mut rt,"getComputedStyle(document.body).backgroundColor"),"rgb(0, 0, 0)");
    assert_eq!(action(&mut rt,"set_appearance",json!({"colorScheme":"system"}))["data"]["colorScheme"],"system");
    assert_eq!(evaluate(&mut rt, scheme),original);
    assert_eq!(evaluate(&mut rt, "systemDark.matches"), original);
    let recording = action(&mut rt,"recording_start",json!({}));
    assert_eq!(recording["data"]["recording"],true,"{recording}");
    assert_eq!(recording["data"]["maxSizeBytes"], 50 * 1024 * 1024);
    assert!(rect(&rt, "browser-stop-recording").is_some());
    assert_eq!(action(&mut rt,"click",json!({"selector":"#change"}))["status"],"acted");
    let waited = action(&mut rt,"wait_for",json!({"selector":"p","urlIncludes":"/preview","text":"Updated","timeoutMs":3000}));
    assert_eq!(waited["data"]["matched"],true,"{waited}");
    let timeout = action(&mut rt,"wait_for",json!({"text":"updated","timeoutMs":350}));
    assert_eq!(timeout["data"]["timedOut"],true,"{timeout}");
    let mismatch = action(&mut rt,"wait_for",json!({"text":"Updated","selector":"#absent","timeoutMs":400}));
    assert_eq!(mismatch["data"]["matched"],false,"{mismatch}");
    let saved = action(&mut rt,"recording_stop",json!({}));
    let video = &saved["data"];
    assert_eq!(video["id"],ticket,"{saved}");
    assert!(video["frames"].as_u64().unwrap() >= 2, "{video}");
    let path = video["path"].as_str().unwrap();
    let metadata = std::fs::metadata(path).unwrap();
    assert_eq!(metadata.len(), video["sizeBytes"].as_u64().unwrap());
    assert!(metadata.len() <= 50 * 1024 * 1024);
    assert!(std::path::Path::new(path).starts_with(crate::development_directory().unwrap()));
    eprintln!("movie {video}");
    assert_eq!(action(&mut rt,"resize",json!({"mode":"freeform","width":1024,"height":768}))["data"]["viewport"]["width"],1024);
    settle(&mut rt);
    assert_eq!(evaluate(&mut rt, "innerWidth"),1024);
    assert_eq!(action(&mut rt,"resize",json!({"mode":"fill"}))["status"],"acted");
    action(&mut rt,"click",json!({"selector":"#ask"}));
    wait(&mut rt,"armed dialog",|rt| rt.state.engine.as_ref().unwrap().chromium.as_ref().unwrap()
        .prompt(rt.state.tabs[1].id).is_some_and(|p| p.armed));
    let question = action(&mut rt,"status",json!({}));
    let dialog = &question["data"]["dialog"];
    assert_eq!(dialog["kind"],"prompt","{question}");
    assert!(!question.to_string().contains("secret") && !question.to_string().contains("Fixture detail"));
    assert_eq!(action(&mut rt,"dialog",json!({"dialogId":"old","accept":true}))["error"],"changed");
    let answer = json!({"dialogId":dialog["dialogId"],"accept":true,"promptText":"Answered"});
    assert_eq!(action(&mut rt,"dialog",answer.clone())["data"]["answered"],true);
    ready(&mut rt, "Answered");
    assert_eq!(action(&mut rt,"dialog",answer)["error"],"changed");
    assert_eq!(action(&mut rt,"recording_start",json!({}))["data"]["recording"],true);
    click(&mut rt, "browser-stop-recording");
    let ended = receive(&mut rt);
    assert_eq!(ended, json!({"type":"recording-ended","threadId":"thread","tabId":"preview","recordingId":ticket}));
    assert!(!rt.state.recording_tab(rt.state.tabs[1].id));
    assert_eq!(action(&mut rt,"recording_stop",json!({}))["error"],"missing-recording");
    assert_eq!(action(&mut rt,"recording_start",json!({}))["data"]["recording"],true);
    click(&mut rt, "browser-device-control");
    tick(&mut rt);
    assert!(!rt.state.recording_tab(rt.state.tabs[1].id));
    assert_eq!(action(&mut rt,"recording_stop",json!({}))["error"],"changed");
    assert_eq!(std::fs::metadata(path).unwrap().len(), metadata.len());

    // A managed HTTP challenge can only be dismissed, even with the right ID.
    rt.state.device_command(&session, &json!({"type":"open", "threadId":"thread","tabId":"auth",
        "url":format!("{site}/cancel")}),true);
    let auth = receive(&mut rt);
    assert_eq!(auth["type"], "attached");
    let challenge = |rt: &mut Surface, op: &str, input: Value| -> Value {
        rt.state.device_command(&session, &json!({"type":"manage-tabs","operation":"action","action":op,
            "localTabId":auth["localTabId"],"binding":{"threadId":"thread","tabId":"auth"},
            "controlRevision":0,"requestId":op,"input":input}),true);
        receive(rt)["result"].clone()
    };
    wait(&mut rt, "managed sign-in notice", |rt| rt.state.engine.as_ref().unwrap().chromium.as_ref().unwrap()
        .prompt(rt.state.tabs[2].id).is_some_and(|p| p.armed));
    let status = challenge(&mut rt, "status", json!({}));
    let notice = &status["data"]["authChallenge"];
    assert_eq!(notice["dismissOnly"], true, "{status}");
    assert!(!status.to_string().contains("Test fixture"));
    let auth_id = &notice["authChallengeId"];
    assert_eq!(challenge(&mut rt, "dialog", json!({"authChallengeId":auth_id, "accept":true}))["error"],"changed");
    assert_eq!(challenge(&mut rt, "dialog", json!({"authChallengeId":"stale", "accept":false}))["error"],"changed");
    let dismissed = challenge(&mut rt, "dialog", json!({"authChallengeId":auth_id, "accept":false}));
    assert_eq!(dismissed["data"]["answered"],true, "{dismissed}");
    assert!(challenge(&mut rt, "status", json!({}))["data"]["authChallenge"].is_null());
    rt.state.send(Cmd::Shutdown);
}
