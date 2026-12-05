use super::*;

#[test]
fn password_origin_requires_https_and_matches_the_full_origin() {
    let origin = |url| https_origin(&Url::parse(url).unwrap());
    assert_eq!(
        origin("https://EXAMPLE.test:443/login"),
        Some("https://example.test".into())
    );
    assert_eq!(
        origin("https://example.test:8443/login"),
        Some("https://example.test:8443".into())
    );
    assert_eq!(
        origin("https://id.example.test/login"),
        Some("https://id.example.test".into())
    );
    assert_eq!(origin("https://person@example.test"), None);
    assert_eq!(origin("http://example.test"), None);
    assert_eq!(origin("about:blank"), None);
}

#[test]
#[ignore = "requires the isolated WebKit and Secret Service fixture runner"]
fn password_fixture_fills_the_same_document_and_never_submits() {
    assert_eq!(
        std::env::var("TOT_PASSWORD_FIXTURE").as_deref(),
        Ok("isolated")
    );
    assert!(
        std::env::var("XDG_DATA_HOME").is_ok_and(|home| home.contains("/tot-password-fixture."))
    );
    assert!(std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|bus| bus.starts_with("unix:")));
    gtk::init().expect("private display fixture");
    let context = glib::MainContext::default();
    context.block_on(async {
        let web_context = webkit2gtk::WebContext::new_ephemeral();
        let view = WebView::with_context(&web_context);
        bind_world(&view);
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.add(&view);
        window.show_all();

        let page = Url::parse("https://signin.example.test/login").unwrap();
        let origin = https_origin(&page).unwrap();
        let account = "fixture-user";
        let password = "fixture-password\" \\ €";
        let html = r#"<form method="post" action="/account" onsubmit="document.title='submitted';return false">
          <input autocomplete="username" name="account">
          <input type="password" autocomplete="current-password">
          <button>Sign in</button>
        </form><iframe srcdoc="<input type='password' value='not the top document'>"></iframe>"#;
        load(&view, &page, html).await;
        assert_eq!(probe(&view, "window.isSecureContext").await, serde_json::json!(true));
        eprintln!("WebKitGTK fixture WebAuthn API: {}",
            probe(&view, "[typeof PublicKeyCredential, typeof navigator.credentials]").await);
        let values = "Array.from(document.querySelectorAll('form input'), input => input.value)";
        probe(&view, &format!("document.querySelector('input').value = {}", serde_json::json!(account))).await;
        probe(&view, &format!("document.querySelector('[type=password]').value = {}", serde_json::json!(password))).await;
        assert!(operate_on_page(&view, PasswordAction::Save, &page, &origin, || true).await.is_ok());
        for foreign in ["https://other.example.test", "https://signin.example.test:8443"] {
            assert!(keyring(foreign, PasswordAction::Fill, None).await.is_err());
        }

        load(&view, &page, html).await;
        assert_eq!(probe(&view, values).await, serde_json::json!(["", ""]));
        assert!(keyring(&origin, PasswordAction::Fill, None).await.is_ok());
        assert_eq!(
            operate_on_page(&view, PasswordAction::Fill, &page, &origin, || true).await,
            Ok("Password filled. Submit the form when you’re ready."),
        );
        assert!(probe(&view, values).await == serde_json::json!([account, password]));
        assert_eq!(probe(&view, "document.title").await, serde_json::json!(""));

        load(&view, &page, html).await;
        probe(&view, "document.querySelector('input').value = 'another-account'").await;
        assert!(operate_on_page(&view, PasswordAction::Fill, &page, &origin, || true).await.is_err());
        assert_eq!(probe(&view, values).await, serde_json::json!(["another-account", ""]));

        for markup in [
            html.replace("action=\"/account\"", "action=\"https://other.example.test/\""),
            html.replace("<button>", "<button formaction=\"https://other.example.test/\">"),
            html.replace("current-password", "new-password"),
            html.replace("type=\"password\"", "type=\"password\" style=\"opacity:0\""),
            html.replace("method=\"post\"", "method=\"get\""),
            html.replace("<button>", "<input type=\"password\"><button>"),
        ] {
            load(&view, &page, &markup).await;
            assert!(operate_on_page(&view, PasswordAction::Fill, &page, &origin, || true).await.is_err());
            assert_eq!(probe(&view, "document.querySelector('[type=password]').value").await, serde_json::json!(""));
        }

        load(&view, &page, html).await;
        assert_eq!(form(&view, &origin, &page, "arm", "same-page", None).await.as_deref(), Some("ready"));
        load(&view, &page, html).await;
        let saved = keyring(&origin, PasswordAction::Fill, None).await.unwrap().unwrap();
        assert!(form(&view, &origin, &page, "fill", "same-page", Some(&saved)).await.is_none());
        assert!(probe(&view, values).await == serde_json::json!(["", ""]));
        let checks = Cell::new(0);
        let result = operate_on_page(&view, PasswordAction::Fill, &page, &origin, || {
            checks.set(checks.get() + 1);
            checks.get() < 2
        }).await;
        assert_eq!(result, Err(PAGE_CHANGED));
        assert!(probe(&view, values).await == serde_json::json!(["", ""]));

        assert!(operate_on_page(&view, PasswordAction::Forget, &page, &origin, || true).await.is_ok());
        assert!(keyring(&origin, PasswordAction::Fill, None).await.is_err());
        assert!(probe(&view, values).await == serde_json::json!(["", ""]));
    });
}

async fn load(view: &WebView, page: &Url, html: &str) {
    let loaded = Rc::new(Cell::new(false));
    let handler = view.connect_load_changed({
        let loaded = loaded.clone();
        move |_, event| {
            if event == webkit2gtk::LoadEvent::Finished {
                loaded.set(true);
            }
        }
    });
    view.load_html(html, Some(page.as_str()));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !loaded.get() && std::time::Instant::now() < deadline {
        glib::timeout_future(Duration::from_millis(10)).await;
    }
    view.disconnect(handler);
    assert!(loaded.get(), "synthetic WebKit document did not load");
}

async fn probe(view: &WebView, expression: &str) -> serde_json::Value {
    use javascriptcore::ValueExt;
    #[allow(deprecated)]
    let result = view
        .run_javascript_in_world_future(
            &format!("JSON.stringify({expression})"),
            "TotPasswordFixture",
        )
        .await
        .expect("fixture script");
    serde_json::from_str(&result.js_value().unwrap().to_str()).expect("fixture script result")
}
