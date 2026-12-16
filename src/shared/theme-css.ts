// Custom CSS that restyles Tot's own interface. The fetch checks are adapted from T3 Code's
// packages/shared/src/themeCss.ts (MIT, see backend/LICENSE).

export const THEME_CSS_MAX = 50_000;

const FETCHES_BY_STRING = /image-set\(|\bsrc\(/i;
// Only CSS whitespace may come first. \s also matches U+00A0, which makes the address relative.
const URL_NOT_LOCAL = /url\((?![ \t\n\f\r]*["']?(?:data:|#))/i;
// Read tokens left to right, as CSS does: a url( inside a string loads nothing, and a quote in an
// unquoted url( is not a string. A quoted url() that is not data: or #id keeps `url(` for the check.
const URL_OR_STRING =
  /url\((?![ \t\n\f\r]*["'])[^)]*|url\([ \t\n\f\r]*("[^"\n\r\f]*"|'[^'\n\r\f]*')|"[^"\n\r\f]*"|'[^'\n\r\f]*'/gi;

function fetchesByText(code: string): boolean {
  const outsideStrings = code.replace(URL_OR_STRING, (token, urlString: string | undefined) => {
    if (urlString !== undefined) return /^["'](?:data:|#)/i.test(urlString) ? "" : "url(";
    return token.startsWith('"') || token.startsWith("'") ? "" : token;
  });
  return FETCHES_BY_STRING.test(outsideStrings) || URL_NOT_LOCAL.test(outsideStrings);
}

/**
 * Whether one declaration value can load a remote file. The client drops those declarations.
 * A value with var() stays unparsed until use, and an escape can spell `var` or `url` in it,
 * so every value that still has a backslash is refused.
 */
export function themeCssValueFetches(value: string): boolean {
  return value.includes("\\") || fetchesByText(value);
}

/** A text check for early feedback. CSS escapes can dodge it; the client check is the guard. */
export function themeCssLoadsRemoteFiles(css: string): boolean {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return /@import/i.test(code) || fetchesByText(code);
}

/** Selectors that custom CSS may rely on. Other class names are Tailwind utilities and change. */
export const THEME_CSS_HOOKS = [
  { selector: "[data-chat-header]", styles: "chat header" },
  { selector: '[data-slot="sidebar"]', styles: "projects sidebar" },
  { selector: '[data-slot="sidebar-menu-button"]', styles: "sidebar row" },
  { selector: "[data-timeline-surface]", styles: "conversation area" },
  { selector: '[data-slot="message-scroller"]', styles: "conversation scroller" },
  { selector: '[data-slot="message"]', styles: "one message" },
  { selector: '[data-slot="message-content"]', styles: "message text" },
  { selector: '[data-slot="chat-answer"]', styles: "Tot's answer" },
  { selector: '[data-slot="code-block"]', styles: "code block" },
  { selector: "[data-chat-composer-form]", styles: "composer" },
  { selector: "[data-chat-composer-main-surface]", styles: "composer card" },
  { selector: "[data-composer-controls]", styles: "composer controls row" },
  { selector: '[data-slot="catch-up"]', styles: "While you were away panel" },
  { selector: '[data-slot="task-outcome"]', styles: "finished task card" },
  { selector: '[data-slot="tot-working-card"]', styles: "working card" },
  { selector: '[data-slot="work-summary"]', styles: "Tasks bar" },
  { selector: '[data-slot="workbench-header"]', styles: "work area header" },
  { selector: '[data-slot="button"]', styles: "button" },
  { selector: '[data-slot="card"]', styles: "card" },
  { selector: '[data-slot="dialog-content"]', styles: "dialog" },
  { selector: '[data-slot="popover-content"]', styles: "popover" },
  { selector: '[data-slot="dropdown-menu-content"]', styles: "menu" },
  { selector: '[data-slot="tooltip-content"]', styles: "tooltip" },
  { selector: '[data-slot="switch"]', styles: "switch" },
  { selector: '[data-slot="textarea"]', styles: "text area" },
] as const;

export const THEME_COLOR_VARIABLES = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--border",
  "--input",
  "--ring",
  "--sidebar",
  "--sidebar-foreground",
  "--tot-accent",
  "--tot-composer-surface",
  "--tot-waiting",
  "--tot-settled",
  "--radius",
  "--font-sans",
] as const;

/** What Tot needs to restyle its own interface. `tot_ui_theme` read returns it. */
export const THEME_GUIDE = [
  "Custom CSS restyles Tot's own app on web and desktop, after Tot's styles.",
  "Prefer overriding CSS variables on :root (light) and .dark (dark) over styling elements.",
  `Variables: ${THEME_COLOR_VARIABLES.join(", ")}.`,
  "It cannot load files: no @import, no image-set(), and url() only with data: or #id.",
  `It holds ${String(THEME_CSS_MAX).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} characters, so keep any data: image near 30 KB.`,
  "Tot's own rules can be more specific. If a rule has no effect, add !important.",
  "Icons are `svg`; stroke-width restyles them.",
  "",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "For a focused edit, append the requested overrides using the revision from read. A successful write applies live; briefly confirm what changed.",
  "set replaces the whole stylesheet, so read first and include rules to keep. reset removes it;",
  "the user can also reset it in Settings.",
].join("\n");
