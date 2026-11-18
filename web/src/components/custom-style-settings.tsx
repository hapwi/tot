import { useState } from "react";

import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { post } from "@/lib/api";
import { usingDefaultStyle } from "@/lib/theme-css";

/** The saved /customize style, applied on top of the theme. Changes are described in chat. */
export function CustomStyleSettings({
  css,
  canUndo,
  refresh,
}: {
  css: string;
  canUndo: boolean | undefined;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(action: "reset" | "undo") {
    setBusy(true);
    setError("");
    try {
      await post("/api/ui-theme", { action });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The style could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection title="Custom style">
      <SettingsRow
        title={css ? "Custom style is on" : "No custom style"}
        description={
          usingDefaultStyle()
            ? "This window is using the default style. Your saved style still applies to your other clients."
            : "Describe a change with /customize in chat. It applies on top of the theme."
        }
      >
        {(canUndo || css) && (
          <div className="flex flex-wrap gap-2">
            {(canUndo ?? Boolean(css)) && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void save("undo")}>
                Undo last change
              </Button>
            )}
            {css && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save("reset")}>
                Remove custom style
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
