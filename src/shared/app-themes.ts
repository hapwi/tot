// Colour themes for Tot's interface. Tot is the default palette. The others are
// T3 Code's bundled themes: T3 Code's default palette plus its built-in T3 Chat, Grove, Ocean, Ember
// and Iris, copied from T3 Code's packages/shared/src/themePalettes.ts (MIT, see backend/LICENSE) at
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
      canvas: "#0a0a0a",
      surface: "#111111",
      surfaceOverlay: "#111111",
      text: "#f5f5f5",
      border: "#191919",
      input: "#1e1e1e",
      focus: "#346bf1",
      accent: "#346bf1",
      secondary: "#111111",
      secondaryForeground: "#f5f5f5",
      muted: "#111111",
      mutedForeground: "#818181",
      accentSurface: "#141414",
      accentSurfaceForeground: "#f5f5f5",
      messageSurface: "#141414",
      messageAction: "#346bf1",
      messageActionForeground: "#ffffff",
      error: "#fb414a",
      sidebar: "#000000",
      sidebarForeground: "#f1f3f7",
      sidebarRowSelected: "#111111",
      sidebarBorder: "#141414",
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
  grove: {
    label: "Grove",
    light: {
      canvas: "oklch(0.972369 0.005497 157.15)",
      surface: "oklch(0.972369 0.005497 157.15)",
      surfaceOverlay: "oklch(0.932695 0.003778 160.944)",
      text: "oklch(0.222003 0.03479 328.979)",
      border: "oklch(0.864831 0.01312 167.255)",
      input: "oklch(0.829746 0.016084 168.234)",
      focus: "oklch(0.523295 0.112292 158.089)",
      accent: "oklch(0.523295 0.112292 158.089)",
      secondary: "oklch(0.936464 0.014601 163.554)",
      secondaryForeground: "oklch(0.222003 0.03479 328.979)",
      muted: "oklch(0.945455 0.012308 162.879)",
      mutedForeground: "oklch(0.527266 0.012309 320.683)",
      accentSurface: "oklch(0.909438 0.021521 164.612)",
      accentSurfaceForeground: "oklch(0.222003 0.03479 328.979)",
      messageSurface: "oklch(0.891377 0.026164 164.929)",
      messageAction: "oklch(0.535028 0.106403 77.549)",
      messageActionForeground: "oklch(0.990339 0.008411 325.64)",
      error: "oklch(0.637823 0.237287 25.436)",
      sidebar: "oklch(0.936464 0.014601 163.554)",
      sidebarForeground: "oklch(0.222003 0.03479 328.979)",
      sidebarRowSelected: "oklch(0.836654 0.040284 165.149)",
      sidebarBorder: "oklch(0.860274 0.010287 168.339)",
    },
    dark: {
      canvas: "oklch(0.260865 0.02152 162.75)",
      surface: "oklch(0.260865 0.02152 162.75)",
      surfaceOverlay: "oklch(0.411828 0.014378 166.627)",
      text: "oklch(0.990339 0.008411 325.64)",
      border: "oklch(0.457475 0.044046 160.971)",
      input: "oklch(0.519849 0.049896 160.863)",
      focus: "oklch(0.796228 0.133058 157.319)",
      accent: "oklch(0.796228 0.133058 157.319)",
      secondary: "oklch(0.380487 0.048313 159.608)",
      secondaryForeground: "oklch(0.990339 0.008411 325.64)",
      muted: "oklch(0.339728 0.039456 160.274)",
      mutedForeground: "oklch(0.715427 0.010896 171.428)",
      accentSurface: "oklch(0.437021 0.060312 158.962)",
      accentSurfaceForeground: "oklch(0.990339 0.008411 325.64)",
      messageSurface: "oklch(0.470111 0.067221 158.676)",
      messageAction: "oklch(0.791603 0.129713 83.299)",
      messageActionForeground: "oklch(0.222003 0.03479 328.979)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0.309925 0.032827 160.944)",
      sidebarForeground: "oklch(0.990339 0.008411 325.64)",
      sidebarRowSelected: "oklch(0.437466 0.060406 158.958)",
      sidebarBorder: "oklch(0.569253 0.015933 167.062)",
    },
  },
  ocean: {
    label: "Ocean",
    light: {
      canvas: "oklch(0.974199 0.002856 241.597)",
      surface: "oklch(0.974199 0.002856 241.597)",
      surfaceOverlay: "oklch(0.934442 0.003181 269.1)",
      text: "oklch(0.222003 0.03479 328.979)",
      border: "oklch(0.867646 0.013482 252.362)",
      input: "oklch(0.832939 0.017389 252.598)",
      focus: "oklch(0.536684 0.120219 247.01)",
      accent: "oklch(0.536684 0.120219 247.01)",
      secondary: "oklch(0.939254 0.01193 241.729)",
      secondaryForeground: "oklch(0.222003 0.03479 328.979)",
      muted: "oklch(0.948004 0.009649 241.695)",
      mutedForeground: "oklch(0.528741 0.01828 313.823)",
      accentSurface: "oklch(0.91295 0.018827 241.836)",
      accentSurfaceForeground: "oklch(0.222003 0.03479 328.979)",
      messageSurface: "oklch(0.895373 0.023469 241.913)",
      messageAction: "oklch(0.493961 0.08175 201.584)",
      messageActionForeground: "oklch(0.990339 0.008411 325.64)",
      error: "oklch(0.637823 0.237287 25.436)",
      sidebar: "oklch(0.939254 0.01193 241.729)",
      sidebarForeground: "oklch(0.222003 0.03479 328.979)",
      sidebarRowSelected: "oklch(0.842113 0.037689 242.174)",
      sidebarBorder: "oklch(0.862823 0.011384 256.926)",
    },
    dark: {
      canvas: "oklch(0.242641 0.024125 250.573)",
      surface: "oklch(0.242641 0.024125 250.573)",
      surfaceOverlay: "oklch(0.398517 0.018232 255.72)",
      text: "oklch(0.990339 0.008411 325.64)",
      border: "oklch(0.438653 0.039496 245.44)",
      input: "oklch(0.500905 0.043574 244.781)",
      focus: "oklch(0.758933 0.105833 241.548)",
      accent: "oklch(0.758933 0.105833 241.548)",
      secondary: "oklch(0.358725 0.043145 244.911)",
      secondaryForeground: "oklch(0.990339 0.008411 325.64)",
      muted: "oklch(0.319287 0.036766 246.065)",
      mutedForeground: "oklch(0.691936 0.016294 261.588)",
      accentSurface: "oklch(0.413315 0.051874 243.855)",
      accentSurfaceForeground: "oklch(0.990339 0.008411 325.64)",
      messageSurface: "oklch(0.445224 0.056936 243.413)",
      messageAction: "oklch(0.793363 0.105022 199.893)",
      messageActionForeground: "oklch(0.222003 0.03479 328.979)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0.290387 0.032043 247.274)",
      sidebarForeground: "oklch(0.990339 0.008411 325.64)",
      sidebarRowSelected: "oklch(0.413744 0.051943 243.848)",
      sidebarBorder: "oklch(0.55859 0.019001 256.223)",
    },
  },
  ember: {
    label: "Ember",
    light: {
      canvas: "oklch(0.976527 0.002685 60.725)",
      surface: "oklch(0.976527 0.002685 60.725)",
      surfaceOverlay: "oklch(0.936659 0.002879 29.96)",
      text: "oklch(0.222003 0.03479 328.979)",
      border: "oklch(0.870631 0.013204 39.431)",
      input: "oklch(0.836213 0.017153 38.661)",
      focus: "oklch(0.552831 0.129438 44.656)",
      accent: "oklch(0.552831 0.129438 44.656)",
      secondary: "oklch(0.942267 0.01151 50.785)",
      secondaryForeground: "oklch(0.222003 0.03479 328.979)",
      muted: "oklch(0.950842 0.009273 51.528)",
      mutedForeground: "oklch(0.530413 0.018453 341.181)",
      accentSurface: "oklch(0.916502 0.01832 49.597)",
      accentSurfaceForeground: "oklch(0.222003 0.03479 328.979)",
      messageSurface: "oklch(0.899296 0.022939 49.163)",
      messageAction: "oklch(0.516323 0.161628 24.82)",
      messageActionForeground: "oklch(0.990339 0.008411 325.64)",
      error: "oklch(0.637823 0.237287 25.436)",
      sidebar: "oklch(0.942267 0.01151 50.785)",
      sidebarForeground: "oklch(0.222003 0.03479 328.979)",
      sidebarRowSelected: "oklch(0.84723 0.037292 48.403)",
      sidebarBorder: "oklch(0.865593 0.011154 35.246)",
    },
    dark: {
      canvas: "oklch(0.245899 0.019144 42.044)",
      surface: "oklch(0.245899 0.019144 42.044)",
      surfaceOverlay: "oklch(0.401111 0.014308 34.896)",
      text: "oklch(0.990339 0.008411 325.64)",
      border: "oklch(0.44099 0.040202 48.807)",
      input: "oklch(0.503003 0.045721 49.44)",
      focus: "oklch(0.762174 0.124117 52.082)",
      accent: "oklch(0.762174 0.124117 52.082)",
      secondary: "oklch(0.361499 0.044052 49.515)",
      secondaryForeground: "oklch(0.990339 0.008411 325.64)",
      muted: "oklch(0.322144 0.03574 48.309)",
      mutedForeground: "oklch(0.692479 0.015227 30.963)",
      accentSurface: "oklch(0.416048 0.055354 50.484)",
      accentSurfaceForeground: "oklch(0.990339 0.008411 325.64)",
      messageSurface: "oklch(0.447961 0.061874 50.849)",
      messageAction: "oklch(0.747955 0.135578 29.432)",
      messageActionForeground: "oklch(0.222003 0.03479 328.979)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0.293349 0.029554 46.882)",
      sidebarForeground: "oklch(0.990339 0.008411 325.64)",
      sidebarRowSelected: "oklch(0.416477 0.055442 50.489)",
      sidebarBorder: "oklch(0.560372 0.016998 36.179)",
    },
  },
  iris: {
    label: "Iris",
    light: {
      canvas: "oklch(0.976531 0.003855 303.226)",
      surface: "oklch(0.976531 0.003855 303.226)",
      surfaceOverlay: "oklch(0.936665 0.005041 310.132)",
      text: "oklch(0.222003 0.03479 328.979)",
      border: "oklch(0.869608 0.018226 303.859)",
      input: "oklch(0.834773 0.023405 303.676)",
      focus: "oklch(0.525348 0.15373 294.176)",
      accent: "oklch(0.525348 0.15373 294.176)",
      secondary: "oklch(0.941387 0.014687 300.474)",
      secondaryForeground: "oklch(0.222003 0.03479 328.979)",
      muted: "oklch(0.950194 0.011956 300.733)",
      mutedForeground: "oklch(0.529955 0.022319 321.556)",
      accentSurface: "oklch(0.914882 0.022965 299.986)",
      accentSurfaceForeground: "oklch(0.222003 0.03479 328.979)",
      messageSurface: "oklch(0.897143 0.028558 299.758)",
      messageAction: "oklch(0.516084 0.185229 340.776)",
      messageActionForeground: "oklch(0.990339 0.008411 325.64)",
      error: "oklch(0.637823 0.237287 25.436)",
      sidebar: "oklch(0.941387 0.014687 300.474)",
      sidebarForeground: "oklch(0.222003 0.03479 328.979)",
      sidebarRowSelected: "oklch(0.843236 0.045818 299.198)",
      sidebarBorder: "oklch(0.864805 0.015938 305.371)",
    },
    dark: {
      canvas: "oklch(0.225975 0.031062 293.741)",
      surface: "oklch(0.225975 0.031062 293.741)",
      surfaceOverlay: "oklch(0.386739 0.024023 297.509)",
      text: "oklch(0.990339 0.008411 325.64)",
      border: "oklch(0.40874 0.058536 295.893)",
      input: "oklch(0.46756 0.065775 296.265)",
      focus: "oklch(0.671712 0.169136 293.929)",
      accent: "oklch(0.671712 0.169136 293.929)",
      secondary: "oklch(0.325405 0.063614 294.23)",
      secondaryForeground: "oklch(0.990339 0.008411 325.64)",
      muted: "oklch(0.291515 0.05276 294.209)",
      mutedForeground: "oklch(0.663321 0.025932 301.862)",
      accentSurface: "oklch(0.372436 0.07841 294.204)",
      accentSurfaceForeground: "oklch(0.990339 0.008411 325.64)",
      messageSurface: "oklch(0.399975 0.086965 294.177)",
      messageAction: "oklch(0.789904 0.130063 337.621)",
      messageActionForeground: "oklch(0.222003 0.03479 328.979)",
      error: "oklch(0.655108 0.221148 23.473)",
      sidebar: "oklch(0.266743 0.044689 294.138)",
      sidebarForeground: "oklch(0.990339 0.008411 325.64)",
      sidebarRowSelected: "oklch(0.372806 0.078525 294.203)",
      sidebarBorder: "oklch(0.545895 0.027522 299.871)",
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
