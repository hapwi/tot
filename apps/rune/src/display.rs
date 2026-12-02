//! Window system selection, made once at startup before any thread runs.
//!
//! The Work area browser owns the Linux process setup (`tot_rune::prepare_process`): with an X
//! display it makes the window an X11 one, including XWayland under a Wayland compositor, so
//! WebKitGTK can embed in it. Without one the window uses native Wayland, where everything except
//! the embedded browser works. This module calls that setup exactly once, honours a forced choice
//! in `TOT_RUNE_WINDOW_BACKEND` (`x11` or `wayland`), and publishes the result there as `x11`,
//! `wayland` or `native`.
pub const BACKEND_VAR: &str = "TOT_RUNE_WINDOW_BACKEND";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Backend {
    X11,
    Wayland,
    Native,
    Unavailable,
}

pub fn choose(forced: Option<&str>, x11: bool, wayland: bool) -> Result<Backend, String> {
    match forced.filter(|value| !value.is_empty()) {
        Some("x11") if x11 => Ok(Backend::X11),
        Some("wayland") if wayland => Ok(Backend::Wayland),
        Some("x11" | "wayland") => Err(format!(
            "{BACKEND_VAR} asks for a display that this session does not provide."
        )),
        Some(_) => Err(format!("{BACKEND_VAR} must be x11 or wayland.")),
        None if x11 => Ok(Backend::X11),
        None if wayland => Ok(Backend::Wayland),
        None => Ok(Backend::Unavailable),
    }
}

fn present(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|value| !value.is_empty())
}

/// Must run first in `main`, on the main thread, before any other thread starts.
pub fn select() -> Result<(), String> {
    let backend = if cfg!(target_os = "linux") {
        let forced = std::env::var(BACKEND_VAR).ok();
        let backend = choose(
            forced.as_deref(),
            present("DISPLAY"),
            present("WAYLAND_DISPLAY"),
        )?;
        if backend == Backend::Wayland {
            // SAFETY: single-threaded; keeps the browser setup from switching this window to X11.
            unsafe { std::env::remove_var("DISPLAY") };
        }
        backend
    } else {
        Backend::Native
    };
    // The browser's process setup: on Linux it selects X11 when an X display remains.
    let _ = tot_rune::prepare_process();
    let published = match backend {
        Backend::X11 => Some("x11"),
        Backend::Wayland => Some("wayland"),
        Backend::Native => Some("native"),
        Backend::Unavailable => None,
    };
    // SAFETY: still single-threaded, as above.
    unsafe {
        match published {
            Some(value) => std::env::set_var(BACKEND_VAR, value),
            None => std::env::remove_var(BACKEND_VAR),
        }
    }
    Ok(())
}

pub fn backend() -> Backend {
    match std::env::var(BACKEND_VAR).as_deref() {
        Ok("x11") => Backend::X11,
        Ok("wayland") => Backend::Wayland,
        Ok("native") => Backend::Native,
        _ => Backend::Unavailable,
    }
}

/// Confirms a window can open, and says what is limited when it can.
pub fn require_window() -> Result<(), String> {
    match backend() {
        Backend::Unavailable => Err(
            "No graphical display is available. Start Tot from a desktop session with X11 (DISPLAY) or Wayland (WAYLAND_DISPLAY)."
                .into(),
        ),
        Backend::Wayland => {
            eprintln!(
                "tot-rune: No X11 display is available, so the Work area browser cannot be embedded. Everything else works. Enable XWayland to use it."
            );
            Ok(())
        }
        Backend::X11 | Backend::Native => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_x11_for_the_embedded_browser() {
        assert_eq!(choose(None, true, true).unwrap(), Backend::X11);
        assert_eq!(choose(None, false, true).unwrap(), Backend::Wayland);
        assert_eq!(choose(None, false, false).unwrap(), Backend::Unavailable);
    }

    #[test]
    fn honours_and_checks_a_forced_choice() {
        assert_eq!(
            choose(Some("wayland"), true, true).unwrap(),
            Backend::Wayland
        );
        assert!(choose(Some("x11"), false, true).is_err());
        assert!(choose(Some("metal"), true, true).is_err());
    }
}
