import { createHash } from "node:crypto";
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
      "Restyle Tot's own interface with custom CSS, only when the user asks, for example a message starting with /customize. Read first for selectors and a revision. For a focused override, append just the new rules with that revision. Read subsequent pages using nextOffset before replacing the whole sheet with set. Undo restores the previous style and reset removes it. Changes apply live on web and desktop. Writes need the user's exact words as evidence.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { enum: ["read", "append", "set", "undo", "reset"] },
        offset: { type: "integer", minimum: 0, maximum: THEME_CSS_MAX },
        revision: {
          type: "string",
          description: "Revision returned by read. Include it when editing or reading later pages.",
        },
        css: { type: "string", maxLength: THEME_CSS_MAX },
        evidence: {
          type: "string",
          description: "For append, set, undo and reset, quote the current user message authorizing this action verbatim.",
        },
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
  const current = uiThemeCss(store);
  const revision = createHash("sha256").update(current).digest("hex");
  if (args.revision !== undefined && args.revision !== revision)
    throw new Error("The saved style changed. Read it again before applying your edit.");
  if (action === "read") {
    const offset = args.offset ?? 0;
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > current.length
    )
      throw new Error("Use the nextOffset returned by read.");
    // Both chat transports can carry 8 KiB. Count JSON-escaped bytes, including Unicode.
    let end = offset;
    let remaining = 4500;
    for (const character of current.slice(offset)) {
      remaining -= Buffer.byteLength(JSON.stringify(character)) - 2;
      if (remaining < 0) break;
      end += character.length;
    }
    return {
      css: current.slice(offset, end),
      revision,
      nextOffset: end < current.length ? end : null,
      ...(offset === 0 ? { guide: THEME_GUIDE } : {}),
    };
  }
  if (action === "append") {
    if (!args.revision || typeof args.css !== "string" || !args.css.trim())
      throw new Error("Append needs CSS and the revision returned by read.");
    setUiTheme(store, [current, args.css.trim()].filter(Boolean).join("\n"));
  } else if (action === "set") {
    if (typeof args.css !== "string") throw new Error("set needs css.");
    setUiTheme(store, args.css.trim());
  } else if (action === "undo") {
    setUiTheme(store, store.get("ui-theme")?.previous ?? "");
  } else if (action === "reset") {
    setUiTheme(store, "");
  } else throw new Error("Choose read, append, set, undo or reset.");
  return { ok: true, characters: uiThemeCss(store).length };
}
