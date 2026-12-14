// Tot is the default. T3 Code and T3 Chat are adapted from T3 Code's
// packages/shared/src/themePalettes.ts (MIT, see backend/LICENSE) at
// commit c48825322d and reduced to the colour roles Tot maps onto its own tokens.
//
// The server validates saved choices against this list, src/theme-init.ts paints the first frame from
// it, and web/src/themes.css is rendered from it by appThemeCss(); test/app-themes.test.ts keeps all
// three in step.

export const appThemeRoles = [
  "canvas",
  "surface",
  "surfaceOverlay",
  "text",
  "border",
  "input",
  "focus",
  "accent",
  "secondary",
  "secondaryForeground",
  "muted",
  "mutedForeground",
  "accentSurface",
  "accentSurfaceForeground",
  "messageSurface",
  "messageAction",
  "messageActionForeground",
  "error",
  "sidebar",
  "sidebarForeground",
  "sidebarRowSelected",
  "sidebarBorder",
] as const;
export type AppThemeRole = (typeof appThemeRoles)[number];
export type AppThemeColors = Readonly<Record<AppThemeRole, string>>;

export const bundledThemes = {
  "tot-bot": {
    label: "Tot",
    light: {
      canvas: "oklch(0.973146 0 0)",
      surface: "oklch(0.988087 0 0)",
      surfaceOverlay: "oklch(0.988087 0 0)",
      text: "oklch(0.273936 0.005477 286.033)",
      border: "oklch(0.907562 0.004045 286.319)",
      input: "oklch(0.858774 0.005471 286.284)",
      focus: "oklch(0.487701 0.217531 264.105)",
      accent: "oklch(0.487701 0.217531 264.105)",
      secondary: "oklch(0.964154 0 0)",
      secondaryForeground: "oklch(0.273936 0.005477 286.033)",
      muted: "oklch(0.964154 0 0)",
      mutedForeground: "oklch(0.524253 0.015552 285.851)",
      accentSurface: "oklch(0.946388 0.001333 286.374)",
      accentSurfaceForeground: "oklch(0.210331 0.00586 285.885)",
      messageSurface: "oklch(0.946388 0.001333 286.374)",
      messageAction: "oklch(0.487701 0.217531 264.105)",
      messageActionForeground: "oklch(1 0 0)",
      error: "oklch(0.637823 0.237287 25.436)",
      sidebar: "oklch(0.952131 0 0)",
      sidebarForeground: "oklch(0.273936 0.005477 286.033)",
      sidebarRowSelected: "oklch(0.979129 0 0)",
      sidebarBorder: "oklch(0.907562 0.004045 286.319)",
    },
    dark: {
      canvas: "oklch(0.191251 0 0)",
      surface: "oklch(0.222129 0 0)",
      surfaceOverlay: "oklch(0.222129 0 0)",
      text: "oklch(0.970151 0 0)",
      border: "oklch(0.260325 0 0)",
      input: "oklch(0.285017 0 0)",
      focus: "oklch(0.570912 0.210134 263.99)",
      accent: "oklch(0.570912 0.210134 263.99)",
      secondary: "oklch(0.222129 0 0)",
      secondaryForeground: "oklch(0.970151 0 0)",
      muted: "oklch(0.222129 0 0)",
      mutedForeground: "oklch(0.646727 0 0)",
      accentSurface: "oklch(0.235031 0 0)",
      accentSurfaceForeground: "oklch(0.970151 0 0)",
      messageSurface: "oklch(0.235031 0 0)",
      messageAction: "oklch(0.570912 0.210134 263.99)",
      messageActionForeground: "oklch(1 0 0)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0.22645 0 0)",
      sidebarForeground: "oklch(0.963768 0.005758 264.532)",
      sidebarRowSelected: "oklch(0.285017 0 0)",
      sidebarBorder: "oklch(0.28908 0 0)",
    },
  },
  "t3-code": {
    label: "T3 Code",
    light: {
      canvas: "#fcfcfc",
      surface: "#ffffff",
      surfaceOverlay: "#ffffff",
      text: "#27272a",
      border: "#e4e4e7",
      input: "#d4d4d8",
      focus: "#1b4ed8",
      accent: "#1b4ed8",
      secondary: "#fafafa",
      secondaryForeground: "#27272a",
      muted: "#fafafa",
      mutedForeground: "#71717b",
      accentSurface: "#f4f4f5",
      accentSurfaceForeground: "#18181b",
      messageSurface: "#f4f4f5",
      messageAction: "#1b4ed8",
      messageActionForeground: "#ffffff",
      error: "#fb2c36",
      sidebar: "#fafafa",
      sidebarForeground: "#27272a",
      sidebarRowSelected: "#ffffff",
      sidebarBorder: "#e4e4e7",
    },
    dark: {
      canvas: "oklch(0 0 0)",
      surface: "oklch(0.177638 0 0)",
      surfaceOverlay: "oklch(0.177638 0 0)",
      text: "oklch(0.970151 0 0)",
      border: "oklch(0.213423 0 0)",
      input: "oklch(0.235031 0 0)",
      focus: "oklch(0.570912 0.210134 263.99)",
      accent: "oklch(0.570912 0.210134 263.99)",
      secondary: "oklch(0.177638 0 0)",
      secondaryForeground: "oklch(0.970151 0 0)",
      muted: "oklch(0.177638 0 0)",
      mutedForeground: "oklch(0.603247 0 0)",
      accentSurface: "oklch(0.191251 0 0)",
      accentSurfaceForeground: "oklch(0.970151 0 0)",
      messageSurface: "oklch(0.191251 0 0)",
      messageAction: "oklch(0.570912 0.210134 263.99)",
      messageActionForeground: "oklch(1 0 0)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0 0 0)",
      sidebarForeground: "oklch(0.963768 0.005758 264.532)",
      sidebarRowSelected: "oklch(0.177638 0 0)",
      sidebarBorder: "oklch(0.191251 0 0)",
    },
  },
  "t3-chat": {
    label: "T3 Chat",
    light: {
      canvas: "oklch(0.982446 0.010114 325.653)",
      surface: "#ffffff",
      surfaceOverlay: "oklch(1 0 0)",
      text: "#342739",
      border: "#d8cbd7",
      input: "#877585",
      focus: "#ab265f",
      accent: "#ae285f",
      secondary: "#eedfec",
      secondaryForeground: "oklch(0.444777 0.134061 324.799)",
      muted: "oklch(0.802407 0.090963 345.892)",
      mutedForeground: "#665566",
      accentSurface: "oklch(0.939552 0.024286 321.664)",
      accentSurfaceForeground: "oklch(0.396296 0.025134 285.196)",
      messageSurface: "oklch(0.926746 0.037898 332.6)",
      messageAction: "oklch(0.591646 0.217985 0.584)",
      messageActionForeground: "oklch(1 0 0)",
      error: "oklch(0.627117 0.248974 7.734)",
      sidebar: "#f2eaf2",
      sidebarForeground: "#413346",
      sidebarRowSelected: "#e4d4e4",
      sidebarBorder: "#d7c8d7",
    },
    dark: {
      canvas: "oklch(0.22813 0.020366 307.469)",
      surface: "#302935",
      surfaceOverlay: "oklch(0.154761 0.01316 338.901)",
      text: "#f5edf5",
      border: "#514454",
      input: "#89738b",
      focus: "#ef8db7",
      accent: "#aa285e",
      secondary: "#453849",
      secondaryForeground: "oklch(0.848252 0.038248 307.961)",
      muted: "oklch(0.360924 0.021469 316.83)",
      mutedForeground: "#c5b6c7",
      accentSurface: "oklch(0.364912 0.050794 308.491)",
      accentSurfaceForeground: "oklch(0.964695 0.009139 341.803)",
      messageSurface: "oklch(0.273791 0.025541 309.079)",
      messageAction: "oklch(0.460685 0.185347 4.099)",
      messageActionForeground: "oklch(0.901233 0.057189 343.694)",
      error: "oklch(0.458704 0.169677 3.815)",
      sidebar: "#211c25",
      sidebarForeground: "#eee4f0",
      sidebarRowSelected: "#48384d",
      sidebarBorder: "#4b3d50",
    },
  },
} as const satisfies Record<string, { label: string; light: AppThemeColors; dark: AppThemeColors }>;

export type AppThemeId = keyof typeof bundledThemes;
export const appThemeIds = Object.keys(bundledThemes) as AppThemeId[];
export const defaultAppTheme: AppThemeId = "tot-bot";

export const appThemeLabels = Object.fromEntries(
  Object.entries(bundledThemes).map(([id, theme]) => [id, theme.label]),
) as Record<AppThemeId, string>;

export function parseAppTheme(value: unknown): AppThemeId | undefined {
  return appThemeIds.find((id) => id === value);
}

/** Older clients and hosts have no saved theme; anything unknown shows Tot's own look. */
export function normalizeAppTheme(value: unknown): AppThemeId {
  return parseAppTheme(value) ?? defaultAppTheme;
}

export type ThemeMode = "light" | "dark";
/** The theme each appearance uses. Light and dark are chosen independently, as in T3 Code. */
export type AppThemePair = Record<ThemeMode, AppThemeId>;
type SavedThemes = { palette?: unknown; lightPalette?: unknown; darkPalette?: unknown };

/**
 * A saved choice, read leniently: earlier builds saved one `palette` for both appearances, and
 * anything unknown shows Tot.
 */
export function resolveThemePair(saved: SavedThemes | null | undefined): AppThemePair {
  const both = normalizeAppTheme(saved?.palette);
  return {
    light: parseAppTheme(saved?.lightPalette) ?? both,
    dark: parseAppTheme(saved?.darkPalette) ?? both,
  };
}

/** Merges a save request into the stored pair; `palette` sets both. Undefined when the request is invalid. */
export function resolveThemePairSave(
  stored: SavedThemes | null | undefined,
  input: SavedThemes,
): AppThemePair | undefined {
  const base = resolveThemePair(stored);
  const pick = (value: unknown, fallback: AppThemeId) =>
    value === undefined ? fallback : parseAppTheme(value);
  const both = input.palette === undefined ? undefined : parseAppTheme(input.palette);
  if (input.palette !== undefined && !both) return undefined;
  const light = pick(input.lightPalette, both ?? base.light);
  const dark = pick(input.darkPalette, both ?? base.dark);
  return light && dark ? { light, dark } : undefined;
}

/** The page colour behind the shell: phones paint the conversation canvas, wider windows the sidebar. */
export function themeBackground(id: AppThemeId, dark: boolean, phone: boolean): string {
  const mode = bundledThemes[id][dark ? "dark" : "light"];
  return phone ? mode.canvas : mode.sidebar;
}

/** Tot's tokens and the theme role each takes, following T3 Code's role-to-token mapping. */
const tokenRoles: [token: string, role: AppThemeRole][] = [
  ["--background", "canvas"],
  ["--foreground", "text"],
  ["--card", "surface"],
  ["--card-foreground", "text"],
  ["--tot-floating-surface", "surfaceOverlay"],
  ["--tot-floating-hover", "accentSurface"],
  ["--tot-floating-border", "border"],
  ["--tot-floating-border-hover", "input"],
  ["--tot-card-border-hover", "input"],
  ["--popover", "surfaceOverlay"],
  ["--popover-foreground", "text"],
  ["--primary", "messageAction"],
  ["--primary-foreground", "messageActionForeground"],
  ["--secondary", "secondary"],
  ["--secondary-foreground", "secondaryForeground"],
  ["--muted", "muted"],
  ["--muted-foreground", "mutedForeground"],
  ["--accent", "accentSurface"],
  ["--accent-foreground", "accentSurfaceForeground"],
  ["--message-surface", "messageSurface"],
  ["--destructive", "error"],
  ["--border", "border"],
  ["--input", "input"],
  ["--ring", "focus"],
  ["--sidebar", "sidebar"],
  ["--sidebar-foreground", "sidebarForeground"],
  ["--sidebar-primary", "messageAction"],
  ["--sidebar-primary-foreground", "messageActionForeground"],
  ["--sidebar-accent", "sidebarRowSelected"],
  ["--sidebar-accent-foreground", "sidebarForeground"],
  ["--sidebar-border", "sidebarBorder"],
  ["--sidebar-ring", "focus"],
];

/**
 * The contents of web/src/themes.css. Each selector has the specificity of one class, the same as
 * :root and .dark in index.css: this sheet loads after index.css, so a theme replaces the base
 * tokens. The saved /customize sheet is adopted after both, so its overrides win.
 */
export function appThemeCss(): string {
  const block = (selector: string, colors: AppThemeColors) =>
    `${selector} {\n${tokenRoles.map(([token, role]) => `  ${token}: ${colors[role]};`).join("\n")}\n}\n`;
  return [
    "/* Generated from src/shared/app-themes.ts by appThemeCss(); test/app-themes.test.ts checks it. */\n",
    ...Object.entries(bundledThemes).flatMap(([id, theme]) => [
      block(`:where(html:not(.dark))[data-tot-light-theme="${id}"]`, theme.light),
      block(`:where(html.dark)[data-tot-dark-theme="${id}"]`, theme.dark),
    ]),
  ].join("\n");
}
