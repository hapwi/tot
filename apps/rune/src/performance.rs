//! Opt-in, bounded local sampling. No window identifiers, URLs, arguments or content.
use std::{
    collections::HashMap,
    io::Write,
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

static START: OnceLock<Instant> = OnceLock::new();
static FIRST_VIEW: AtomicU64 = AtomicU64::new(0);
static FIRST_DRAW: AtomicU64 = AtomicU64::new(0);
static VIEWS: AtomicU64 = AtomicU64::new(0);
static DRAWS: AtomicU64 = AtomicU64::new(0);
static TABS: AtomicU64 = AtomicU64::new(0);

pub(crate) fn view() {
    if let Some(start) = START.get() {
        if FIRST_VIEW.load(Relaxed) == 0 {
            FIRST_VIEW.store(start.elapsed().as_micros() as u64, Relaxed);
        }
        VIEWS.fetch_add(1, Relaxed);
    }
}

#[cfg(feature = "chromium")]
pub(crate) fn draw(tabs: usize) {
    if let Some(start) = START.get() {
        if FIRST_DRAW.load(Relaxed) == 0 {
            FIRST_DRAW.store(start.elapsed().as_micros() as u64, Relaxed);
        }
        TABS.store(tabs as u64, Relaxed);
        DRAWS.fetch_add(1, Relaxed);
    }
}

#[derive(Default)]
struct Sample {
    desktop_kib: u64,
    browser_kib: u64,
    browser_cpu: f64,
}

fn sample(root: u32, rows: &str) -> Sample {
    let mut stats = Sample::default();
    let mut processes = HashMap::new();
    for line in rows.lines() {
        let mut parts = line.split_whitespace();
        let (Some(pid), Some(parent), Some(rss), Some(cpu)) = (
            parts.next().and_then(|v| v.parse::<u32>().ok()),
            parts.next().and_then(|v| v.parse::<u32>().ok()),
            parts.next().and_then(|v| v.parse::<u64>().ok()),
            parts.next().and_then(|v| v.parse::<f64>().ok()),
        ) else {
            continue;
        };
        if pid == root {
            stats.desktop_kib = rss;
        }
        let name = parts.collect::<Vec<_>>().join(" ").to_ascii_lowercase();
        let browser = [
            "chromium",
            "cef",
            "browser-pane",
            "tot helper",
            "browser-engine",
        ]
        .iter()
        .any(|part| name.contains(part));
        processes.insert(pid, (parent, rss, cpu, browser));
    }
    for &(mut parent, rss, cpu, mut browser) in processes.values() {
        for _ in 0..32 {
            if parent == root {
                if browser {
                    stats.browser_kib += rss;
                    stats.browser_cpu += cpu;
                }
                break;
            }
            let Some(&(next, _, _, helper)) = processes.get(&parent) else {
                break;
            };
            browser |= helper;
            parent = next;
        }
    }
    stats
}

#[cfg(unix)]
pub fn start() {
    use std::os::unix::fs::OpenOptionsExt;
    let Some(path) = std::env::var_os("TOT_PERF_LOG").map(std::path::PathBuf::from) else {
        return;
    };
    if !path.is_absolute() {
        return;
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
    else {
        return;
    };
    let start = *START.get_or_init(Instant::now);
    std::thread::spawn(move || {
        for _ in 0..720 {
            std::thread::sleep(Duration::from_secs(5));
            let Ok(output) = std::process::Command::new("/bin/ps")
                .env("LC_ALL", "C")
                .args(["-axo", "pid=,ppid=,rss=,pcpu=,comm="])
                .output()
            else {
                break;
            };
            if !output.status.success() {
                break;
            }
            let stats = sample(std::process::id(), &String::from_utf8_lossy(&output.stdout));
            let entry = serde_json::json!({
                "elapsedMs":start.elapsed().as_millis(), "firstViewUs": FIRST_VIEW.load(Relaxed),
                "firstDrawUs":FIRST_DRAW.load(Relaxed), "views":VIEWS.swap(0, Relaxed),
                "draws":DRAWS.swap(0, Relaxed), "tabs":TABS.load(Relaxed),
                "desktopRssKiB":stats.desktop_kib, "browserRssKiB":stats.browser_kib,
                "browserCpuPercent":stats.browser_cpu,
            });
            if writeln!(file, "{entry}").is_err() {
                break;
            }
        }
    });
}

#[test]
fn performance_samples_only_owned_browser_processes() {
    let s = sample(
        2,
        "2 1 99 5.2 tot\n4 3 22 1.1 renderer\n3 2 11 0.9 Tot Helper\n5 2 9 0.0 node\n6 1 88 5.0 chromium",
    );
    assert_eq!((s.desktop_kib, s.browser_kib, s.browser_cpu), (99, 33, 2.));
}
