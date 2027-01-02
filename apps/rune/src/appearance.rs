//! App appearance & theme resolution for Rune, sourced directly from `src/shared/app-themes.ts`.
//!
//! Supports host-saved `system`/`light`/`dark` mode and independent light/dark theme palettes,
//! plus optional device-local overrides persisted on this device, and derives native theme-aware
//! inset surfaces with crisp top/bottom bevel and well contrast.

use rune::Color;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const APP_THEMES_TS: &str = include_str!("../../../src/shared/app-themes.ts");

pub const DEFAULT_THEME_ID: &str = "tot-bot";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppearanceMode {
    #[default]
    System,
    Light,
    Dark,
}

impl AppearanceMode {
    pub const ALL: [Self; 3] = [Self::System, Self::Light, Self::Dark];

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim() {
            "system" => Some(Self::System),
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }

    pub fn as_wire(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::System => "System",
            Self::Light => "Light",
            Self::Dark => "Dark",
        }
    }

    pub fn is_dark(self, system_dark: bool) -> bool {
        match self {
            Self::System => system_dark,
            Self::Light => false,
            Self::Dark => true,
        }
    }
}

/// Independent light and dark theme IDs, matching `AppThemePair` in `src/shared/app-themes.ts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThemePair {
    pub light: String,
    pub dark: String,
}

impl Default for ThemePair {
    fn default() -> Self {
        Self {
            light: DEFAULT_THEME_ID.to_owned(),
            dark: DEFAULT_THEME_ID.to_owned(),
        }
    }
}

impl ThemePair {
    /// Leniently resolves a saved theme choice: legacy single `palette` applies to both modes,
    /// independent `lightPalette`/`darkPalette` override each mode, and unknown IDs fall back to Tot.
    pub fn resolve(
        palette: Option<&str>,
        light_palette: Option<&str>,
        dark_palette: Option<&str>,
    ) -> Self {
        let both = normalize_theme_id(palette);
        let light = light_palette.and_then(parse_theme_id).unwrap_or(both);
        let dark = dark_palette.and_then(parse_theme_id).unwrap_or(both);
        Self {
            light: light.to_owned(),
            dark: dark.to_owned(),
        }
    }

    pub fn active_id(&self, dark: bool) -> &str {
        if dark {
            &self.dark
        } else {
            &self.light
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct AppearancePreference {
    pub mode: AppearanceMode,
    pub palettes: ThemePair,
}

impl AppearancePreference {
    pub fn is_dark(&self, system_dark: bool) -> bool {
        self.mode.is_dark(system_dark)
    }

    #[allow(dead_code)]
    pub fn active_theme_id(&self, system_dark: bool) -> &str {
        self.palettes.active_id(self.is_dark(system_dark))
    }
}

/// All 22 colour roles defined for each mode in `src/shared/app-themes.ts`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AppThemeColors {
    pub canvas: Color,
    pub surface: Color,
    pub surface_overlay: Color,
    pub text: Color,
    pub border: Color,
    pub input: Color,
    pub focus: Color,
    pub accent: Color,
    pub secondary: Color,
    pub secondary_foreground: Color,
    pub muted: Color,
    pub muted_foreground: Color,
    pub accent_surface: Color,
    pub accent_surface_foreground: Color,
    pub message_surface: Color,
    pub message_action: Color,
    pub message_action_foreground: Color,
    pub error: Color,
    pub sidebar: Color,
    pub sidebar_foreground: Color,
    pub sidebar_row_selected: Color,
    pub sidebar_border: Color,
}

#[derive(Clone, Debug)]
pub struct BundledTheme {
    pub id: String,
    pub label: String,
    pub light: AppThemeColors,
    pub dark: AppThemeColors,
}

impl BundledTheme {
    pub fn colors(&self, dark: bool) -> &AppThemeColors {
        if dark { &self.dark } else { &self.light }
    }
}

static BUNDLED_THEMES: OnceLock<Vec<BundledTheme>> = OnceLock::new();

pub fn bundled_themes() -> &'static [BundledTheme] {
    BUNDLED_THEMES.get_or_init(|| {
        parse_app_themes_ts(APP_THEMES_TS).expect("src/shared/app-themes.ts must parse cleanly")
    })
}

#[allow(dead_code)]
pub fn default_theme_id() -> &'static str {
    DEFAULT_THEME_ID
}

pub fn parse_theme_id(value: &str) -> Option<&'static str> {
    bundled_themes()
        .iter()
        .find(|theme| theme.id == value)
        .map(|theme| theme.id.as_str())
}

pub fn normalize_theme_id(value: Option<&str>) -> &'static str {
    value.and_then(parse_theme_id).unwrap_or(DEFAULT_THEME_ID)
}

pub fn theme_by_id(id: &str) -> &'static BundledTheme {
    let themes = bundled_themes();
    themes
        .iter()
        .find(|theme| theme.id == id)
        .or_else(|| themes.iter().find(|theme| theme.id == DEFAULT_THEME_ID))
        .unwrap_or(&themes[0])
}

/// Persisted device-local override (JSON on disk).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceAppearanceRecord {
    mode: AppearanceMode,
    light_palette: String,
    dark_palette: String,
}

/// Manages host-synced appearance alongside an optional device-local override.
#[derive(Clone, Debug)]
pub struct AppearanceStore {
    host: AppearancePreference,
    device_override: Option<AppearancePreference>,
    storage_path: Option<PathBuf>,
    fonts: DesktopFonts,
    font_changed: bool,
    /// Closing the window leaves Tot hosting from the system tray, on this device only.
    keep_in_tray: bool,
}

impl Default for AppearanceStore {
    fn default() -> Self {
        Self::new(None)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum DesktopFont {
    Inter,
    OpenMono,
}

impl DesktopFont {
    fn from_inter(inter: bool) -> Self {
        if inter { Self::Inter } else { Self::OpenMono }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct DesktopFonts {
    interface: DesktopFont,
    thread: DesktopFont,
}

impl Default for DesktopFonts {
    fn default() -> Self {
        Self { interface: DesktopFont::Inter, thread: DesktopFont::OpenMono }
    }
}

fn read_fonts(path: &Path) -> DesktopFonts {
    let Ok(raw) = fs::read_to_string(path.with_extension("font")) else {
        return DesktopFonts::default();
    };
    match raw.trim() {
        "Inter" => DesktopFonts { interface: DesktopFont::Inter, thread: DesktopFont::Inter },
        "OpenMono" => DesktopFonts { interface: DesktopFont::OpenMono, thread: DesktopFont::OpenMono },
        json => serde_json::from_str(json).unwrap_or_default(),
    }
}

pub fn read_inter(path: &Path) -> bool {
    read_fonts(path).interface == DesktopFont::Inter
}

impl AppearanceStore {
    pub fn keeps_in_tray(&self) -> bool { self.keep_in_tray }

    pub fn set_keep_in_tray(&mut self, keep: bool) -> Result<(), String> {
        if let Some(path) = self.storage_path.as_ref().map(|path| path.with_extension("tray")) {
            let saved = if keep {
                path.parent().map_or(Ok(()), fs::create_dir_all).and_then(|_| fs::write(&path, "keep"))
            } else {
                fs::remove_file(&path).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
            };
            saved.map_err(|_| "Couldn’t save the tray setting on this computer.")?;
        }
        self.keep_in_tray = keep;
        Ok(())
    }

    pub fn uses_inter(&self) -> bool { self.fonts.interface == DesktopFont::Inter }

    pub fn thread_uses_inter(&self) -> bool { self.fonts.thread == DesktopFont::Inter }

    pub fn take_font_change(&mut self) -> bool { std::mem::take(&mut self.font_changed) }

    pub fn set_inter(&mut self, inter: bool) -> Result<(), String> {
        self.save_fonts(DesktopFonts { interface: DesktopFont::from_inter(inter), ..self.fonts })
    }

    pub fn set_thread_inter(&mut self, inter: bool) -> Result<(), String> {
        self.save_fonts(DesktopFonts { thread: DesktopFont::from_inter(inter), ..self.fonts })
    }

    pub fn reset_fonts(&mut self) -> Result<(), String> {
        self.save_fonts(DesktopFonts::default())
    }

    fn save_fonts(&mut self, fonts: DesktopFonts) -> Result<(), String> {
        if fonts == self.fonts { return Ok(()); }
        if let Some(path) = &self.storage_path {
            let path = path.with_extension("font");
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir).map_err(|_| "Couldn’t prepare local font settings.")?;
            }
            let json = serde_json::to_string(&fonts).map_err(|_| "Couldn’t save font settings.")?;
            let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
            if fs::write(&tmp, json).and_then(|_| fs::rename(&tmp, &path)).is_err() {
                let _ = fs::remove_file(tmp);
                return Err("Couldn’t save fonts on this computer.".into());
            }
        }
        self.fonts = fonts;
        self.font_changed = true;
        Ok(())
    }

    pub fn new(storage_path: Option<PathBuf>) -> Self {
        let device_override = storage_path
            .as_deref()
            .and_then(load_device_override);
        Self {
            host: storage_path.as_ref().and_then(|p| load_device_override(&p.with_extension("host.json"))).unwrap_or_default(),
            device_override,
            fonts: storage_path.as_deref().map(read_fonts).unwrap_or_default(),
            font_changed: false,
            keep_in_tray: storage_path.as_deref().is_some_and(|path| path.with_extension("tray").exists()),
            storage_path,
        }
    }

    pub fn load_default() -> Self {
        Self::new(default_device_storage_path())
    }

    #[allow(dead_code)]
    pub fn host(&self) -> &AppearancePreference {
        &self.host
    }

    #[allow(dead_code)]
    pub fn device_override(&self) -> Option<&AppearancePreference> {
        self.device_override.as_ref()
    }

    pub fn has_device_override(&self) -> bool {
        self.device_override.is_some()
    }

    pub fn effective(&self) -> &AppearancePreference {
        self.device_override.as_ref().unwrap_or(&self.host)
    }

    pub fn sync_host(&mut self, pref: AppearancePreference) {
        self.host = AppearancePreference {
            mode: pref.mode,
            palettes: ThemePair::resolve(
                None,
                Some(&pref.palettes.light),
                Some(&pref.palettes.dark),
            ),
        };
    }

    pub fn remember_host(&mut self, pref: AppearancePreference) {
        self.sync_host(pref);
        if let Some(path) = &self.storage_path {
            let cache = path.with_extension("host.json");
            if load_device_override(&cache).as_ref() != Some(&self.host) {
                // The host remains authoritative if this device cannot cache its last theme.
                let _ = save_device_override(&cache, Some(&self.host));
            }
        }
    }

    /// Sets or clears the device-local appearance override and persists it if a storage path is set.
    pub fn set_device_override(&mut self, pref: Option<AppearancePreference>) -> Result<(), String> {
        let normalized = pref.map(|p| AppearancePreference {
            mode: p.mode,
            palettes: ThemePair::resolve(None, Some(&p.palettes.light), Some(&p.palettes.dark)),
        });
        if let Some(path) = &self.storage_path {
            save_device_override(path, normalized.as_ref())?;
        }
        self.device_override = normalized;
        Ok(())
    }

    pub fn resolve_palette(&self, system_dark: bool) -> (bool, &'static BundledTheme) {
        let pref = self.effective();
        let dark = pref.is_dark(system_dark);
        let theme = theme_by_id(pref.palettes.active_id(dark));
        (dark, theme)
    }

    pub fn resolve_colors(&self, system_dark: bool) -> ThemeColors {
        let (dark, theme) = self.resolve_palette(system_dark);
        ThemeColors::from_theme(theme, dark)
    }
}

pub(crate) fn default_device_storage_path() -> Option<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME")
        && !xdg.trim().is_empty()
    {
        return Some(PathBuf::from(xdg).join("tot").join("rune-appearance.json"));
    }
    let home = std::env::var("HOME").ok()?;
    if home.trim().is_empty() {
        return None;
    }
    Some(
        PathBuf::from(home)
            .join(".config")
            .join("tot")
            .join("rune-appearance.json"),
    )
}

fn load_device_override(path: &Path) -> Option<AppearancePreference> {
    let raw = fs::read_to_string(path).ok()?;
    let record: DeviceAppearanceRecord = serde_json::from_str(&raw).ok()?;
    Some(AppearancePreference {
        mode: record.mode,
        palettes: ThemePair::resolve(
            None,
            Some(&record.light_palette),
            Some(&record.dark_palette),
        ),
    })
}

fn save_device_override(path: &Path, pref: Option<&AppearancePreference>) -> Result<(), String> {
    match pref {
        None => {
            if path.exists() {
                fs::remove_file(path)
                    .map_err(|_| "Couldn’t clear this device’s saved theme.".to_owned())?;
            }
            Ok(())
        }
        Some(pref) => {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|_| "Couldn’t prepare local theme storage.".to_owned())?;
            }
            let record = DeviceAppearanceRecord {
                mode: pref.mode,
                light_palette: pref.palettes.light.clone(),
                dark_palette: pref.palettes.dark.clone(),
            };
            let json = serde_json::to_string_pretty(&record)
                .map_err(|_| "Couldn’t serialize device theme.".to_owned())?;
            let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
            let result = fs::write(&temp, json).and_then(|_| fs::rename(&temp, path));
            if result.is_err() { let _ = fs::remove_file(&temp); }
            result.map_err(|_| "Couldn’t save this device’s theme.".to_owned())
        }
    }
}

/// Complete native Rune colour palette derived from an active `BundledTheme`, preserving
/// inset-surface separation and top/bottom edge contrast across every theme.
#[derive(Clone, Copy, Debug)]
pub struct ThemeColors {
    pub dark: bool,
    /// Window chrome behind the rail and the inset panels.
    pub chrome: Color,
    /// Inset panel surface.
    pub panel: Color,
    /// Grouped rows and code blocks inside a panel.
    pub card: Color,
    pub search: Color,
    pub composer: Color,
    pub raised: Color,
    pub active: Color,
    pub hover: Color,
    pub pill: Color,
    pub edge: Color,
    /// Lit top edge of panels and raised surfaces.
    pub edge_top: Color,
    pub edge_soft: Color,
    pub shine: Color,
    pub mark_edge: Color,
    pub text: Color,
    pub prose: Color,
    pub secondary: Color,
    pub muted: Color,
    pub working: Color,
    pub working_bg: Color,
    pub paused: Color,
    pub paused_bg: Color,
    pub waiting: Color,
    pub waiting_bg: Color,
    pub action: Color,
    pub action_top: Color,
    pub on_action: Color,
    pub shadow: Color,
    /// Recessed wells: grouped rows, trays and return controls sunk into their surface.
    pub well: Color,
    pub well_hover: Color,
    /// Shaded upper edge of a well.
    pub well_top: Color,
    /// Faint lit lower rim of a well.
    pub well_rim: Color,
    pub well_shade: Color,
    pub well_side: Color,
    /// Additional semantic tokens for Settings & Usage native surfaces.
    pub error: Color,
    pub accent: Color,
    #[allow(dead_code)]
    pub focus: Color,
    #[allow(dead_code)]
    pub message_surface: Color,
    #[allow(dead_code)]
    pub sidebar_border: Color,
}

impl ThemeColors {
    pub(crate) fn settings_group_fill(&self) -> Color {
        self.panel.mix(self.card, 0.72)
    }

    // Derive the inset from its parent so similar card and well colors still separate.
    pub(crate) fn settings_inset_fill(&self) -> Color {
        shift_l(self.settings_group_fill(), if self.dark { -0.065 } else { -0.045 })
    }

    /// Default Tot theme colors for light or dark mode.
    #[allow(dead_code)]
    pub fn new(dark: bool) -> Self {
        Self::from_theme(theme_by_id(DEFAULT_THEME_ID), dark)
    }

    /// Derives native Rune inset-surface colors from a bundled Tot theme.
    pub fn from_theme(theme: &BundledTheme, dark: bool) -> Self {
        let p = theme.colors(dark);
        let white = Color::WHITE;
        let black = Color::BLACK;

        // Inset surface model: `panel` sits lifted inside a slightly deeper `chrome` backdrop.
        let (chrome, panel) = if dark {
            let canvas_l = oklab_l(p.canvas);
            let surface_l = oklab_l(p.surface);
            let sidebar_l = oklab_l(p.sidebar);

            // Panel sits at `surface` (or slightly lifted above `canvas` if they are equal).
            let panel = if surface_l > canvas_l + 0.015 {
                p.surface
            } else {
                shift_l(p.surface, 0.025)
            };
            let panel_l = oklab_l(panel);

            // Chrome is the deeper backdrop behind inset panels. If the theme's sidebar is already
            // darker than the panel by at least 0.035 L (e.g. T3 Code, T3 Chat), honour it directly;
            // otherwise deepen the canvas hue so the inset panel reads as clearly elevated.
            let chrome = if sidebar_l + 0.035 <= panel_l {
                p.sidebar
            } else {
                set_l(p.canvas, (panel_l - 0.055).max(0.06))
            };
            (chrome, panel)
        } else {
            let panel = p.surface;
            let panel_l = oklab_l(panel);
            let sidebar_l = oklab_l(p.sidebar);
            // In light mode, chrome is the quieter recessed surround (`sidebar`), ensured to be
            // at least 0.028 L deeper than `panel` so the inset panel edge reads crisply.
            let chrome = if sidebar_l + 0.028 <= panel_l {
                p.sidebar
            } else {
                set_l(p.sidebar, (panel_l - 0.038).max(0.86))
            };
            (chrome, panel)
        };

        let neutral = dark && theme.id == DEFAULT_THEME_ID && !cfg!(target_os = "ios");
        let chrome = if neutral { shift_l(panel, -0.036) } else { chrome };
        let panel_l = oklab_l(panel);
        let chrome_l = oklab_l(chrome);

        // Card / raised / composer / interactive fills in the theme's own hue.
        let card = if dark {
            let sec_l = oklab_l(p.secondary);
            if sec_l > panel_l + 0.015 && sec_l < panel_l + 0.14 {
                p.secondary
            } else {
                shift_l(panel, 0.038)
            }
        } else {
            let sec_l = oklab_l(p.secondary);
            if sec_l + 0.012 < panel_l && sec_l > panel_l - 0.09 {
                p.secondary
            } else {
                shift_l(panel, -0.028)
            }
        };

        let composer = if dark {
            let ov_l = oklab_l(p.surface_overlay);
            if ov_l > panel_l + 0.01 && ov_l < panel_l + 0.10 {
                p.surface_overlay
            } else {
                shift_l(panel, 0.03)
            }
        } else {
            set_l(p.surface_overlay, (panel_l + 0.015).min(1.0))
        };

        let search = if dark {
            shift_l(chrome, 0.03)
        } else {
            shift_l(chrome, -0.025)
        };

        let raised = if dark {
            let msg_l = oklab_l(p.message_surface);
            if msg_l > panel_l + 0.02 && msg_l < panel_l + 0.16 {
                p.message_surface
            } else {
                shift_l(panel, 0.06)
            }
        } else {
            let acc_l = oklab_l(p.accent_surface);
            if acc_l < panel_l - 0.015 && acc_l > panel_l - 0.10 {
                p.accent_surface
            } else {
                shift_l(panel, -0.04)
            }
        };

        let raised = if neutral { shift_l(panel, 0.067) } else { raised };
        let composer = if neutral { shift_l(panel, -0.018) } else { composer };
        let active = if dark {
            let sel_l = oklab_l(p.sidebar_row_selected);
            if sel_l > chrome_l + 0.04 {
                p.sidebar_row_selected
            } else {
                shift_l(panel, 0.045)
            }
        } else {
            set_l(p.surface, (panel_l + 0.012).min(1.0))
        };

        let hover = if dark {
            shift_l(panel, 0.032)
        } else {
            shift_l(chrome, -0.022)
        };

        // The dark T3 sidebar has the same selected fill as the inset panel.
        // Lift the selection above hover while keeping its neutral hue.
        let active = if neutral || (dark && theme.id == "t3-code") {
            shift_l(panel, 0.07)
        } else { active };
        let pill = if dark {
            shift_l(panel, 0.065)
        } else {
            shift_l(panel, -0.05)
        };

        // Top/bottom bevel edges on inset panels and raised controls:
        // `edge_top` is always noticeably lighter than `edge` for clean top/bottom contrast.
        let edge = if dark {
            let b_l = oklab_l(p.border);
            if b_l > panel_l + 0.03 && b_l < panel_l + 0.24 {
                p.border
            } else {
                shift_l(panel, 0.085)
            }
        } else {
            let b_l = oklab_l(p.border);
            if b_l < panel_l - 0.04 && b_l > panel_l - 0.22 {
                p.border
            } else {
                shift_l(panel, -0.095)
            }
        };
        let edge_top = if dark {
            set_l(edge, (oklab_l(edge) + 0.085).min(0.68))
        } else {
            set_l(edge, (oklab_l(edge) + 0.055).min(0.995))
        };
        let edge_soft = if dark {
            mix_oklab(panel, edge, 0.55)
        } else {
            mix_oklab(panel, edge, 0.45)
        };

        // Recessed wells: sunk deeper than chrome, with crisp top/bottom contour contrast.
        // Light mode: darker top edge (`well_top < well < well_rim`).
        // Dark mode: subtle upper contour above the deep well, brighter lower rim (`well < well_top < well_rim`),
        // paired with a deeper top inset shadow (`well_shade`).
        let well = if neutral {
            shift_l(panel, -0.055)
        } else if dark {
            set_l(chrome, (chrome_l - 0.060).max(0.03))
        } else {
            set_l(chrome, (chrome_l - 0.045).max(0.82))
        };
        let well_l = oklab_l(well);
        let well_hover = if dark {
            shift_l(well, 0.05)
        } else {
            shift_l(well, -0.028)
        };
        let well_top = if dark {
            set_l(edge, (chrome_l + 0.065).clamp(well_l + 0.05, 0.34))
        } else {
            set_l(well, (well_l - 0.075).max(0.70))
        };
        let well_rim = if dark {
            set_l(edge, (oklab_l(well_top) + 0.055).min(0.46))
        } else {
            set_l(panel, (well_l + 0.085).min(1.0))
        };

        let text = p.text;
        let prose = mix_oklab(p.text, p.muted_foreground, if dark { 0.22 } else { 0.16 });
        let secondary = mix_oklab(p.text, p.muted_foreground, if dark { 0.62 } else { 0.58 });
        let muted = p.muted_foreground;

        // Primary action button uses the theme's `messageAction` + lit top edge.
        let action = p.message_action;
        let action_top = shift_l(action, if dark { 0.07 } else { 0.055 });
        let on_action = p.message_action_foreground;

        // Semantic status colors harmonized against the active panel surface.
        let working = if dark {
            rune::color::hex("#5CC79E").unwrap()
        } else {
            rune::color::hex("#1C805F").unwrap()
        };
        let working_bg = mix_oklab(panel, working, if dark { 0.16 } else { 0.13 });
        let paused = if dark {
            rune::color::hex("#E1B35E").unwrap()
        } else {
            rune::color::hex("#946016").unwrap()
        };
        let paused_bg = mix_oklab(panel, paused, if dark { 0.15 } else { 0.13 });
        let waiting = p.error;
        let waiting_bg = mix_oklab(panel, waiting, if dark { 0.18 } else { 0.13 });

        Self {
            dark,
            chrome,
            panel,
            card,
            search,
            composer,
            raised,
            active,
            hover,
            pill,
            edge,
            edge_top,
            edge_soft,
            shine: if dark {
                white.alpha(0.045)
            } else {
                white.alpha(0.72)
            },
            mark_edge: if dark {
                white.alpha(0.10)
            } else {
                black.alpha(0.09)
            },
            text,
            prose,
            secondary,
            muted,
            working,
            working_bg,
            paused,
            paused_bg,
            waiting,
            waiting_bg,
            action,
            action_top,
            on_action,
            shadow: if dark {
                black.alpha(0.42)
            } else {
                black.alpha(0.07)
            },
            well,
            well_hover,
            well_top,
            well_rim,
            well_shade: black.alpha(if neutral { 0.32 } else if dark { 0.70 } else { 0.13 }),
            well_side: black.alpha(if neutral { 0.05 } else if dark { 0.34 } else { 0.05 }),
            error: p.error,
            accent: p.accent,
            focus: p.focus,
            message_surface: p.message_surface,
            sidebar_border: p.sidebar_border,
        }
    }

    pub fn status(&self, value: &str) -> Color {
        match value {
            "Working" | "Finished" => self.working,
            "Paused" => self.paused,
            "Needs your response" | "Approval needed" => self.waiting,
            _ => self.muted,
        }
    }

    pub fn status_bg(&self, value: &str) -> Color {
        match value {
            "Working" => self.working_bg,
            "Paused" => self.paused_bg,
            "Needs your response" | "Approval needed" => self.waiting_bg,
            _ => self.pill,
        }
    }

    pub fn needs_attention(value: &str) -> bool {
        matches!(value, "Needs your response" | "Approval needed")
    }
}

pub fn oklab_l(color: Color) -> f32 {
    color.to_oklab()[0]
}

fn shift_l(color: Color, delta: f32) -> Color {
    let [l, a, b, alpha] = color.to_oklab();
    Color::from_oklab([(l + delta).clamp(0.0, 1.0), a, b, alpha])
}

fn set_l(color: Color, target_l: f32) -> Color {
    let [_, a, b, alpha] = color.to_oklab();
    Color::from_oklab([target_l.clamp(0.0, 1.0), a, b, alpha])
}

fn mix_oklab(from: Color, to: Color, t: f32) -> Color {
    let [l0, a0, b0, al0] = from.to_oklab();
    let [l1, a1, b1, al1] = to.to_oklab();
    let t = t.clamp(0.0, 1.0);
    Color::from_oklab([
        l0 + (l1 - l0) * t,
        a0 + (a1 - a0) * t,
        b0 + (b1 - b0) * t,
        al0 + (al1 - al0) * t,
    ])
}

// ---------------------------------------------------------------------------
// Parser for `src/shared/app-themes.ts`
// ---------------------------------------------------------------------------

pub fn parse_css_color(raw: &str) -> Result<Color, String> {
    let s = raw.trim();
    if s.starts_with('#') {
        return rune::color::hex(s).ok_or_else(|| format!("invalid hex colour: {s}"));
    }
    if let Some(inner) = s.strip_prefix("oklch(").and_then(|rest| rest.strip_suffix(')')) {
        let (lch_part, alpha_part) = match inner.split_once('/') {
            Some((left, right)) => (left.trim(), Some(right.trim())),
            None => (inner.trim(), None),
        };
        let parts: Vec<&str> = lch_part.split_whitespace().collect();
        if parts.len() != 3 {
            return Err(format!("invalid oklch colour: {s}"));
        }
        let l = parse_l_component(parts[0])?;
        let c: f32 = parts[1]
            .parse()
            .map_err(|_| format!("invalid oklch chroma in {s}"))?;
        let h: f32 = parts[2]
            .trim_end_matches("deg")
            .parse()
            .map_err(|_| format!("invalid oklch hue in {s}"))?;
        let alpha = match alpha_part {
            Some(a) => parse_alpha_component(a)?,
            None => 1.0,
        };
        return Ok(rune::color::oklcha(l, c, h, alpha));
    }
    Err(format!("unsupported colour format: {s}"))
}

fn parse_l_component(token: &str) -> Result<f32, String> {
    if let Some(pct) = token.strip_suffix('%') {
        let val: f32 = pct
            .parse()
            .map_err(|_| format!("invalid percentage lightness: {token}"))?;
        Ok((val / 100.0).clamp(0.0, 1.0))
    } else {
        let val: f32 = token
            .parse()
            .map_err(|_| format!("invalid lightness: {token}"))?;
        Ok(val.clamp(0.0, 1.0))
    }
}

fn parse_alpha_component(token: &str) -> Result<f32, String> {
    if let Some(pct) = token.strip_suffix('%') {
        let val: f32 = pct
            .parse()
            .map_err(|_| format!("invalid percentage alpha: {token}"))?;
        Ok((val / 100.0).clamp(0.0, 1.0))
    } else {
        let val: f32 = token
            .parse()
            .map_err(|_| format!("invalid alpha: {token}"))?;
        Ok(val.clamp(0.0, 1.0))
    }
}

fn parse_app_themes_ts(source: &str) -> Result<Vec<BundledTheme>, String> {
    let marker = "export const bundledThemes =";
    let start = source
        .find(marker)
        .ok_or_else(|| "missing bundledThemes export in app-themes.ts".to_owned())?;
    let after = &source[start + marker.len()..];
    let open = after
        .find('{')
        .ok_or_else(|| "missing opening brace for bundledThemes".to_owned())?;
    let body = extract_braced_block(&after[open..])?;

    let mut themes = Vec::new();
    let mut cursor = 0;
    while cursor < body.len() {
        let rest = &body[cursor..];
        let trimmed_offset = rest.len() - rest.trim_start().len();
        cursor += trimmed_offset;
        if cursor >= body.len() {
            break;
        }
        let rest = &body[cursor..];
        if rest.starts_with("//") {
            cursor += rest.find('\n').map_or(rest.len(), |n| n + 1);
            continue;
        }
        if rest.starts_with(',') {
            cursor += 1;
            continue;
        }
        let (id, consumed) = parse_key(rest)?;
        cursor += consumed;
        let rest = &body[cursor..];
        let brace_pos = rest
            .find('{')
            .ok_or_else(|| format!("missing theme block for {id}"))?;
        let block = extract_braced_block(&rest[brace_pos..])?;
        cursor += brace_pos + block.len() + 2;

        let label = extract_string_field(block, "label")
            .ok_or_else(|| format!("missing label for theme {id}"))?;
        let light_block = extract_named_block(block, "light")
            .ok_or_else(|| format!("missing light block for theme {id}"))?;
        let dark_block = extract_named_block(block, "dark")
            .ok_or_else(|| format!("missing dark block for theme {id}"))?;

        themes.push(BundledTheme {
            id,
            label,
            light: parse_mode_colors(light_block)?,
            dark: parse_mode_colors(dark_block)?,
        });
    }

    if themes.is_empty() {
        return Err("no themes found in app-themes.ts".to_owned());
    }
    Ok(themes)
}

fn extract_braced_block(input: &str) -> Result<&str, String> {
    let bytes = input.as_bytes();
    if bytes.first() != Some(&b'{') {
        return Err("expected '{'".to_owned());
    }
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (i, &b) in bytes.iter().enumerate() {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Ok(&input[1..i]);
                }
            }
            _ => {}
        }
    }
    Err("unterminated '{' block".to_owned())
}

fn parse_key(input: &str) -> Result<(String, usize), String> {
    let trimmed = input.trim_start();
    let leading = input.len() - trimmed.len();
    if let Some(after_quote) = trimmed.strip_prefix('"') {
        let end = after_quote
            .find('"')
            .ok_or_else(|| "unterminated quoted key".to_owned())?;
        let key = after_quote[..end].to_owned();
        let rest = &after_quote[end + 1..];
        let colon = rest
            .find(':')
            .ok_or_else(|| format!("expected ':' after key {key}"))?;
        Ok((key, leading + 1 + end + 1 + colon + 1))
    } else {
        let colon = trimmed
            .find(':')
            .ok_or_else(|| "expected ':' after identifier key".to_owned())?;
        let key = trimmed[..colon].trim().to_owned();
        Ok((key, leading + colon + 1))
    }
}

fn extract_string_field(block: &str, field: &str) -> Option<String> {
    let pattern = format!("{field}:");
    let idx = block.find(&pattern)?;
    let after = block[idx + pattern.len()..].trim_start();
    let after_quote = after.strip_prefix('"')?;
    let end = after_quote.find('"')?;
    Some(after_quote[..end].to_owned())
}

fn extract_named_block<'a>(block: &'a str, name: &str) -> Option<&'a str> {
    let pattern = format!("{name}:");
    let idx = block.find(&pattern)?;
    let after = &block[idx + pattern.len()..];
    let brace = after.find('{')?;
    extract_braced_block(&after[brace..]).ok()
}

fn parse_mode_colors(block: &str) -> Result<AppThemeColors, String> {
    let role = |name: &str| -> Result<Color, String> {
        let raw = extract_string_field(block, name)
            .ok_or_else(|| format!("missing colour role {name}"))?;
        parse_css_color(&raw)
    };
    Ok(AppThemeColors {
        canvas: role("canvas")?,
        surface: role("surface")?,
        surface_overlay: role("surfaceOverlay")?,
        text: role("text")?,
        border: role("border")?,
        input: role("input")?,
        focus: role("focus")?,
        accent: role("accent")?,
        secondary: role("secondary")?,
        secondary_foreground: role("secondaryForeground")?,
        muted: role("muted")?,
        muted_foreground: role("mutedForeground")?,
        accent_surface: role("accentSurface")?,
        accent_surface_foreground: role("accentSurfaceForeground")?,
        message_surface: role("messageSurface")?,
        message_action: role("messageAction")?,
        message_action_foreground: role("messageActionForeground")?,
        error: role("error")?,
        sidebar: role("sidebar")?,
        sidebar_foreground: role("sidebarForeground")?,
        sidebar_row_selected: role("sidebarRowSelected")?,
        sidebar_border: role("sidebarBorder")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_bundled_themes_from_shared_app_themes_ts() {
        let themes = bundled_themes();
        let ids: Vec<&str> = themes.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["tot-bot", "t3-code", "t3-chat"]
        );
        assert_eq!(theme_by_id("tot-bot").label, "Tot");
        assert_eq!(theme_by_id("t3-code").label, "T3 Code");
        assert_eq!(theme_by_id("t3-chat").label, "T3 Chat");
        assert_eq!(normalize_theme_id(Some("unknown-theme")), DEFAULT_THEME_ID);
    }

    #[test]
    fn theme_pair_matches_shared_resolution_semantics() {
        let legacy = ThemePair::resolve(Some("t3-chat"), None, None);
        assert_eq!(legacy.light, "t3-chat");
        assert_eq!(legacy.dark, "t3-chat");

        let split = ThemePair::resolve(Some("t3-chat"), Some("t3-code"), Some("t3-chat"));
        assert_eq!(split.light, "t3-code");
        assert_eq!(split.dark, "t3-chat");

        let fallback = ThemePair::resolve(Some("missing"), Some("bad"), Some("tot-bot"));
        assert_eq!(fallback.light, "tot-bot");
        assert_eq!(fallback.dark, "tot-bot");
    }

    #[test]
    fn dark_code_surfaces_are_neutral_and_selection_stays_distinct() {
        let c = ThemeColors::from_theme(theme_by_id("t3-code"), true);
        for fill in [c.chrome, c.panel, c.card, c.composer, c.active, c.edge, c.raised, c.well, c.message_surface] {
            assert!((fill.r - fill.b).abs() < 0.001 && (fill.g - fill.b).abs() < 0.001);
        }
        assert!(oklab_l(c.active) > oklab_l(c.hover) && c.action.b > c.action.r);
    }

    #[test]
    fn all_themes_preserve_inset_surface_and_top_bottom_contrast() {
        for theme in bundled_themes() {
            for dark in [false, true] {
                let c = ThemeColors::from_theme(theme, dark);
                assert!(
                    oklab_l(c.settings_group_fill()) - oklab_l(c.settings_inset_fill()) >= 0.04,
                    "{} (dark={dark}): settings inset blends into its group",
                    theme.id
                );
                let chrome_l = oklab_l(c.chrome);
                let panel_l = oklab_l(c.panel);
                let edge_l = oklab_l(c.edge);
                let edge_top_l = oklab_l(c.edge_top);
                let well_l = oklab_l(c.well);
                let well_top_l = oklab_l(c.well_top);
                let well_rim_l = oklab_l(c.well_rim);
                let text_l = oklab_l(c.text);

                assert!(
                    panel_l > chrome_l + 0.02,
                    "{} (dark={dark}): inset panel L={panel_l:.3} must lift above chrome L={chrome_l:.3}",
                    theme.id
                );
                assert!(
                    edge_top_l > edge_l + 0.02,
                    "{} (dark={dark}): lit top edge L={edge_top_l:.3} must contrast above bottom edge L={edge_l:.3}",
                    theme.id
                );
                if dark {
                    assert!(
                        well_rim_l > well_top_l && well_top_l > well_l,
                        "{} (dark=true): dark well contour must satisfy rim({well_rim_l:.3}) > top({well_top_l:.3}) > well({well_l:.3})",
                        theme.id
                    );
                } else {
                    assert!(
                        well_rim_l > well_l && well_l > well_top_l,
                        "{} (dark=false): light well contrast must satisfy rim({well_rim_l:.3}) > well({well_l:.3}) > top({well_top_l:.3})",
                        theme.id
                    );
                }
                assert!(
                    (text_l - panel_l).abs() >= 0.45,
                    "{} (dark={dark}): text L={text_l:.3} must contrast cleanly against panel L={panel_l:.3}",
                    theme.id
                );
            }
        }
    }

    #[test]
    fn desktop_font_choices_are_independent_and_persist_locally() {
        let path = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4()));
        let mut store = AppearanceStore::new(Some(path.clone()));
        assert!(store.uses_inter());
        assert!(!store.thread_uses_inter());
        store.reset_fonts().unwrap();
        assert!(!store.take_font_change());
        store.set_inter(false).unwrap();
        assert!(store.take_font_change());
        assert!(!store.take_font_change());
        assert!(!store.thread_uses_inter());
        store.set_thread_inter(true).unwrap();
        assert!(store.take_font_change());
        let mut loaded = AppearanceStore::new(Some(path.clone()));
        assert!(!loaded.uses_inter());
        assert!(loaded.thread_uses_inter());
        assert_eq!(loaded.uses_inter(), read_inter(&path));
        assert!(!loaded.has_device_override());
        assert!(!path.exists());
        assert!(!path.with_extension("host.json").exists());
        loaded.reset_fonts().unwrap();
        assert!(loaded.take_font_change());
        assert!(read_inter(&path));
        assert_eq!(read_fonts(&path), DesktopFonts::default());
        fs::remove_file(path.with_extension("font")).unwrap();
    }

    #[test]
    fn keeping_tot_in_the_tray_is_off_until_chosen_and_persists() {
        let path = std::env::temp_dir().join(format!("tot-tray-{}.json", uuid::Uuid::new_v4()));
        let mut store = AppearanceStore::new(Some(path.clone()));
        assert!(!store.keeps_in_tray());
        store.set_keep_in_tray(false).unwrap();
        store.set_keep_in_tray(true).unwrap();
        assert!(AppearanceStore::new(Some(path.clone())).keeps_in_tray());
        store.set_keep_in_tray(false).unwrap();
        assert!(!AppearanceStore::new(Some(path)).keeps_in_tray());
    }

    #[test]
    fn desktop_font_legacy_choices_apply_to_both_roles() {
        let path = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4()));
        for (value, interface, thread) in [
            ("Inter", true, true),
            ("OpenMono", false, false),
            ("invalid", true, false),
            (r#"{"interface":"Inter","thread":"Unknown"}"#, true, false),
        ] {
            fs::write(path.with_extension("font"), value).unwrap();
            let mut store = AppearanceStore::new(Some(path.clone()));
            assert_eq!(store.uses_inter(), interface);
            assert_eq!(store.thread_uses_inter(), thread);
            assert!(!store.take_font_change());
            store.set_inter(!interface).unwrap();
            assert_eq!(AppearanceStore::new(Some(path.clone())).thread_uses_inter(), thread);
        }
        fs::remove_file(path.with_extension("font")).unwrap();
    }

    #[test]
    fn desktop_font_failed_write_does_not_change_live_choices() {
        let path = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4()));
        let mut store = AppearanceStore::new(Some(path.clone()));
        fs::create_dir(path.with_extension("font")).unwrap();
        assert!(store.set_thread_inter(true).is_err());
        assert!(!store.take_font_change());
        assert!(!store.thread_uses_inter());
        assert!(store.uses_inter());
        fs::remove_dir(path.with_extension("font")).unwrap();
    }

    #[test]
    fn device_override_persists_and_clears_independently_of_host() {
        let unique = format!(
            "tot-rune-appearance-test-{}-{}.json",
            std::process::id(),
            uuid::Uuid::new_v4()
        );
        let dir = std::env::temp_dir().join("tot-rune-check-tests");
        let path = dir.join(unique);

        let mut store = AppearanceStore::new(Some(path.clone()));
        store.remember_host(AppearancePreference {
            mode: AppearanceMode::Light,
            palettes: ThemePair {
                light: "t3-code".into(),
                dark: "t3-chat".into(),
            },
        });
        assert!(!store.has_device_override());
        assert_eq!(store.effective().mode, AppearanceMode::Light);
        assert_eq!(store.effective().palettes.light, "t3-code");

        // Save device-local override.
        store
            .set_device_override(Some(AppearancePreference {
                mode: AppearanceMode::Dark,
                palettes: ThemePair {
                    light: "tot-bot".into(),
                    dark: "t3-chat".into(),
                },
            }))
            .unwrap();
        assert!(store.has_device_override());
        assert_eq!(store.resolve_palette(false).0, true);
        assert_eq!(store.resolve_palette(false).1.id, "t3-chat");

        // Reload from disk verifies persistence.
        let reloaded = AppearanceStore::new(Some(path.clone()));
        assert!(reloaded.has_device_override());
        assert_eq!(reloaded.effective().mode, AppearanceMode::Dark);
        assert_eq!(reloaded.effective().palettes.light, "tot-bot");
        assert_eq!(reloaded.effective().palettes.dark, "t3-chat");

        // Clearing removes file and falls back to host.
        store.set_device_override(None).unwrap();
        assert!(!path.exists());
        let cold = AppearanceStore::new(Some(path.clone()));
        assert!(!cold.has_device_override());
        assert_eq!(cold.effective(), store.host());
        fs::remove_file(path.with_extension("host.json")).unwrap();
        assert_eq!(store.effective().mode, AppearanceMode::Light);
        assert_eq!(store.effective().palettes.light, "t3-code");
    }
}
