import { useEffect, useState } from "react";

import { THEME_CSS_MAX, themeCssLoadsRemoteFiles } from "../../../src/shared/theme-css.ts";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { post } from "@/lib/api";
import { previewThemeCss, usingDefaultStyle } from "@/lib/theme-css";

export function CustomStyleSettings({
  css,
  canUndo,
  refresh,
}: {
  css: string;
  canUndo: boolean | undefined;
  refresh: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ original: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const invalid = draft && themeCssLoadsRemoteFiles(draft.text);
  const changedElsewhere = draft !== null && css !== draft.original;
  const preview = draft && !invalid ? draft.text : null;

  useEffect(() => {
    const frame = requestAnimationFrame(() => previewThemeCss(preview));
    return () => cancelAnimationFrame(frame);
  }, [preview]);
  useEffect(() => () => previewThemeCss(null), []);

  const editing = draft !== null;
  useEffect(() => {
    if (!editing || busy) return;
    // A draft may hide the editor, so Escape must work even when its buttons are hidden.
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setDraft(null);
      setError("");
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [editing, busy]);

  async function save(action: "set" | "reset" | "undo") {
    setBusy(true);
    setError("");
    try {
      await post(
        "/api/ui-theme",
        action === "set" && draft
          ? { action, css: draft.text, original: draft.original }
          : { action },
      );
      await refresh();
      setDraft(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The style could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection title="Custom style">
      <SettingsRow
        title={editing ? <label htmlFor="custom-style-css">Custom CSS</label> : "Interface CSS"}
        description={
          usingDefaultStyle()
            ? "This window is using the default style. Saved edits still apply to your other clients."
            : editing
              ? "Preview changes here as you type. Save to apply them to connected clients."
              : canUndo === undefined
                ? "Use /customize in chat, or update the host to edit CSS here."
                : "Edit the stylesheet here or describe a change with /customize in chat."
        }
        control={
          !editing &&
          canUndo !== undefined && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError("");
                setDraft({ original: css, text: css });
              }}
            >
              Edit CSS
            </Button>
          )
        }
      >
        {draft ? (
          <>
            <Textarea
              id="custom-style-css"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="min-h-36 font-mono text-sm"
              maxLength={THEME_CSS_MAX}
              disabled={busy}
              placeholder={":root {\n  --radius: 12px;\n}"}
              aria-invalid={Boolean(invalid)}
              value={draft.text}
              onChange={(event) => {
                setDraft({ ...draft, text: event.currentTarget.value });
                setError("");
              }}
            />
            <p className="text-xs text-muted-foreground">
              Press Escape to cancel. To recover a hidden interface, open Tot with{" "}
              <code>?defaultStyle=1</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || Boolean(invalid) || changedElsewhere || draft.text.trim() === css}
                onClick={() => void save("set")}
              >
                Save style
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  setError("");
                }}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          (canUndo || css) && (
            <div className="flex flex-wrap gap-2">
              {(canUndo ?? Boolean(css)) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void save("undo")}
                >
                  Undo last change
                </Button>
              )}
              {css && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void save("reset")}
                >
                  Remove custom style
                </Button>
              )}
            </div>
          )
        )}
        {(error || invalid || (changedElsewhere && !busy)) && (
          <p role="alert" className="text-xs text-destructive">
            {error ||
              (invalid
                ? "Custom CSS cannot load external files."
                : "The saved style changed. Copy any edits you want to keep, then cancel and reopen the editor.")}
          </p>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
