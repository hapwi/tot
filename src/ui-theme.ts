import type { Store } from "./store.ts";
import { THEME_CSS_MAX, THEME_GUIDE, themeCssLoadsRemoteFiles } from "./shared/theme-css.ts";

export interface UiTheme {
  css: string;
  updatedAt: string;
  /** The stylesheet this one replaced, so one change can be undone. */
  previous: string | null;
}

export const uiThemeTools = [
  {
    name: "tot_ui_theme",
    description:
      "Restyle Tot's own interface with custom CSS, only when the user asks, for example a message starting with /customize. read returns the current CSS and the guide (variables and stable selectors); call it before set. set replaces the whole stylesheet; undo restores the one before; reset removes it. Changes apply live on web and desktop. Writes need the user's exact words as evidence.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { enum: ["read", "set", "undo", "reset"] },
        css: { type: "string", maxLength: THEME_CSS_MAX },
        evidence: { type: "string" },
      },
    },
  },
];

export function uiThemeCss(store: Pick<Store, "get">) {
  return store.get("ui-theme")?.css ?? "";
}

export function setUiTheme(store: Store, css: string) {
  if (css.length > THEME_CSS_MAX)
    throw new Error(
      `Custom CSS must be at most ${THEME_CSS_MAX.toLocaleString("en-US")} characters.`,
    );
  if (themeCssLoadsRemoteFiles(css))
    throw new Error("Custom CSS cannot load files: no @import, image-set() or remote url().");
  const current = uiThemeCss(store);
  if (css === current) return;
  store.set("ui-theme", { css, updatedAt: new Date().toISOString(), previous: current || null });
}

export function uiThemeCommand(store: Store, args: Record<string, unknown>) {
  const action = String(args.action);
  if (action === "read") return { css: uiThemeCss(store), guide: THEME_GUIDE };
  if (action === "set") {
    if (typeof args.css !== "string") throw new Error("set needs css.");
    setUiTheme(store, args.css.trim());
  } else if (action === "undo") {
    setUiTheme(store, store.get("ui-theme")?.previous ?? "");
  } else if (action === "reset") {
    setUiTheme(store, "");
  } else throw new Error("Choose read, set, undo or reset.");
  return { ok: true, characters: uiThemeCss(store).length };
}
