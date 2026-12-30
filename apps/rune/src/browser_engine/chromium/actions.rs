//! Convert the desktop's closed input vocabulary into managed page actions.
//! Native file reads have a separate, explicit local selection boundary.
use super::*;
use std::path::PathBuf;

pub(super) fn normalize(kind: &str, options: &mut serde_json::Map<String, Value>) -> Result<()> {
    match kind {
        "drag" => {
            for (field, key) in [("source", "from"), ("target", "to")] {
                let target = options.remove(field).ok_or_else(|| anyhow::anyhow!("Missing drag endpoint"))?;
                let id = target.as_str().and_then(|s| s.strip_prefix("aria-ref="))
                    .ok_or_else(|| anyhow::anyhow!("Use current drag references"))?;
                options.insert(key.into(), json!({"ref": id}));
            }
        }
        "press" => {
            let mut keys: Vec<String> = options.remove("modifiers").and_then(|m| m.as_array().cloned())
                .unwrap_or_default().iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
            let key = options.get("key").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("Missing key"))?;
            keys.push(key.to_owned());
            options.insert("key".into(), json!(keys.join("+")));
        }
        _ => {}
    }
    Ok(())
}

// Guard the actual DOM node in an isolated world. No values are read from
// the page. The tab transport checks the current control lease on each input.
pub(super) async fn can_enter(ctx: &ToolContext, id: TabId, args: &Value, url: &str, timeout: u64) -> bool {
    let reference = args["ref"].as_str();
    let selector = args["selector"].as_str();
    let page = if let Ok(tab) = browse_page::state::tab(ctx, id as i64).await {
        let Ok(page) = tab.page(ctx).await else { return false };
        page
    } else { return false };
    let mut values = vec![Arg::Json(json!(url))];
    if reference.is_some() || selector.is_some() {
        let Ok((_, element, _)) = browse_page::resolve_element(ctx, id as i64, reference, selector,
            Duration::from_millis(timeout)).await else { return false };
        if element.frame != page.main_frame() { return false; }
        values.push(Arg::Ref(element.handle));
    }
    let check = r#"(function(url, el = document.activeElement) {
        if (location.href !== url || !/^https?:$/.test(location.protocol)) return false;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
        return !!el && el.isConnected && !el.closest(
            'input[type=password],input[type=file],input[type=hidden],iframe,object,embed,' +
            '[autocomplete*=password i],[autocomplete*=one-time-code i],[autocomplete*=cc- i],[data-private]');
    })"#;
    page.call_helpers_fn(&page.main_frame(), check, &values, false, false).await.is_ok_and(|v| v == true)
}

fn read_chosen(requested: &[PathBuf], chosen: &[PathBuf]) -> Result<Vec<Value>> {
    use std::io::Read;
    if requested.is_empty() || requested.len() > 8 || requested.len() != chosen.len() {
        bail!("File selection changed");
    }
    let mut files = Vec::new();
    let mut remaining = 32 * 1024 * 1024u64;
    for path in requested {
        if !chosen.contains(path) || requested.iter().filter(|p| *p == path).count() != 1 ||
            path.canonicalize()? != *path || !path.symlink_metadata()?.is_file() {
            bail!("Select the requested regular files");
        }
        let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(|| anyhow::anyhow!("Invalid file name"))?;
        let file = fs::File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > remaining { bail!("Upload exceeds 32 MiB"); }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(remaining + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != metadata.len() { bail!("The selected file changed"); }
        remaining -= metadata.len();
        files.push(json!({"name":name, "data":STANDARD.encode(bytes)}));
    }
    Ok(files)
}

pub(super) async fn upload(tab: &Tab, url: &str, ctx: ToolContext, mut args: Value) -> Result<Value> {
    let requested = serde_json::from_value::<Vec<PathBuf>>(args["paths"].take())?;
    if requested.is_empty() { return Ok(json!({"cancelled":true})); }
    let origin = reqwest::Url::parse(url)?.origin().ascii_serialization();
    let title = format!("Select {} for upload to {origin}", if requested.len() == 1 {
        requested[0].file_name().unwrap_or_default().to_string_lossy().to_string()
    } else { format!("{} files", requested.len()) });
    let dialog = rune::FileDialogOptions { title, add_to_recent: false, ..Default::default() };
    let Some(chosen) = rune::FileDialogs::native().open_files(dialog).await? else {
        return Ok(json!({"cancelled":true}));
    };
    let current = || *tab.url.lock().unwrap() == url && super::super::bot_input(tab.id)
        && tab.guard.lock().unwrap().as_deref().is_some_and(DeviceCommandGuard::live);
    if !current() { bail!("The page or browser control changed"); }
    let files = tokio::task::spawn_blocking(move || read_chosen(&requested, &chosen)).await??;
    if !current() { bail!("The page or browser control changed"); }
    let count = files.len();
    let input = args.as_object_mut().unwrap();
    input.remove("paths");
    if !input.contains_key("ref") {
        // Chromium suppressed the page's native chooser. Only resolve a
        // single file input in this document, never click the opener twice.
        input.insert("selector".into(), json!("input[type=file]"));
    }
    input.insert("files".into(), Value::Array(files));
    let send = browse_page::tools().into_iter().find(|t| t.spec().name == "upload")
        .ok_or_else(|| anyhow::anyhow!("File input is not supported"))?;
    if send.call(ctx, args).await?.is_error { bail!("Choose the file input from a fresh snapshot"); }
    Ok(json!({"uploaded":count}))
}

#[test]
fn browser_upload_requires_the_same_locally_chosen_files() {
    let root = std::env::temp_dir().join(format!("tot-picker-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let path = root.canonicalize().unwrap().join("local.txt");
    fs::write(&path, b"selection").unwrap();
    let paths = [path.clone()];
    assert!(read_chosen(&paths, &[]).is_err());
    assert!(read_chosen(&paths, &[std::path::Path::new("/other").to_owned()]).is_err());
    assert_eq!(read_chosen(&paths, &paths).unwrap(), [json!({"name":"local.txt","data":"c2VsZWN0aW9u"})]);
    #[cfg(unix)] {
        let alias = root.join("alias");
        std::os::unix::fs::symlink(path, &alias).unwrap();
        let paths = [alias];
        assert!(read_chosen(&paths, &paths).is_err());
    }
    fs::remove_dir_all(root).unwrap();
}
