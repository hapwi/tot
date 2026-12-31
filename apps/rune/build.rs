use std::path::Path;

#[path = "src/browser_engine/domains.rs"]
mod lists;

fn main() {
    #[cfg(feature = "blood-orb")]
    build_blood_orb();
    for name in ["GeistMonoHighlight", "GeistMonoHighlightDark"] {
        let source = format!("assets/geist/{name}.ttf.gz");
        println!("cargo:rerun-if-changed={source}");
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let mut font = flate2::read::GzDecoder::new(std::fs::File::open(source).unwrap());
        std::io::copy(&mut font, &mut std::fs::File::create(out.join(format!("{name}.ttf"))).unwrap()).unwrap();
    }
    if std::env::var_os("CARGO_FEATURE_CHROMIUM").is_some() {
        use std::io::Read;
        println!("cargo:rerun-if-changed=src/browser_engine/domains.rs");
        println!("cargo:rerun-if-changed=./assets/browser-filter-lists.txt.gz");
        let mut input = String::new();
        flate2::read::GzDecoder::new(&include_bytes!("./assets/browser-filter-lists.txt.gz")[..])
            .take(18 * 1024 * 1024).read_to_string(&mut input).unwrap();
        let domains = lists::domains(&input).expect("invalid packaged browser filters");
        let rule = serde_json::json!([{"id":1,"action":{"type":"block"},"condition":{
            "domainType":"thirdParty","requestDomains":domains,
            "resourceTypes":["script","image","stylesheet","font","xmlhttprequest","media"]
        }}]);
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        std::fs::write(out.join("block.json"), rule.to_string()).unwrap();
    }
    println!("cargo:rustc-check-cfg=cfg(linux_webkit)");
    if cfg!(feature = "linux-webkit") && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-cfg=linux_webkit");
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

// Only the desktop development launcher opts into this renderer. Link it once
// so frames never need to cross a process or network boundary.
#[cfg(feature = "blood-orb")]
fn build_blood_orb() {
    for entry in std::fs::read_dir("paint").unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() && path.extension().is_some_and(|ext| ext == "blood") {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let status = std::process::Command::new("blood")
        .current_dir("paint")
        .args(["build", "paint", "--release", "--opt", "3", "--emit", "staticlib", "-o"])
        .arg(out.join("libtot_paint.a"))
        .status()
        .expect("Blood compiler for the desktop orb");
    assert!(status.success(), "Blood orb build failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=tot_paint");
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
