use std::path::Path;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        build_wayland_host();
    }
    println!("cargo:rerun-if-env-changed=TOT_APP_VERSION");
    let pkg_json = Path::new("../../package.json");
    println!("cargo:rerun-if-changed={}", pkg_json.display());

    let version = std::env::var("TOT_APP_VERSION")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
        .or_else(|| {
            let text = std::fs::read_to_string(pkg_json).ok()?;
            // Minimal, dependency-free extraction of top-level `"version": "..."` from package.json.
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("\"version\"") {
                    let rest = rest.trim_start().strip_prefix(':')?.trim_start();
                    let rest = rest.strip_prefix('"')?;
                    let end = rest.find('"')?;
                    let candidate = &rest[..end];
                    if !candidate.is_empty() {
                        return Some(candidate.to_owned());
                    }
                }
            }
            None
        })
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned());

    println!("cargo:rustc-env=TOT_APP_VERSION={version}");
}

fn build_wayland_host() {
    let sources = Path::new("src/gtk_host/native");
    println!("cargo:rerun-if-changed={}", sources.display());
    let gtk = pkg_config::probe_library("gtk+-3.0").expect("GTK 3 development files");
    let wayland = pkg_config::probe_library("wayland-client").expect("Wayland client development files");
    cc::Build::new()
        .includes(gtk.include_paths)
        .includes(wayland.include_paths)
        .include(sources)
        .files(["gtk_bridge.c", "presented_pane.c", "presentation-time-protocol.c"].map(|p| sources.join(p)))
        .flag_if_supported("-Wno-unused-parameter")
        .compile("tot_wayland_host");
}
