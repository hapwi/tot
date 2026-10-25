import { useEffect, useState } from "react";
import { GlobeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { desktopBridge } from "@/lib/workbench-bridge";
import {
  importFailureMessage,
  type BrowserImportSource,
  type BrowserLoginStatus,
} from "../../../desktop/browser-login-types.ts";

export function BrowserLoginSettings({ active }: { active: boolean }) {
  const bridge = desktopBridge()?.browserLogin;
  const [status, setStatus] = useState<BrowserLoginStatus | null>(null);
  const [sources, setSources] = useState<BrowserImportSource[]>([]);
  const [selection, setSelection] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const busy = status?.import.status === "reading" || status?.import.status === "writing";

  async function refresh() {
    if (!bridge) return;
    setLoading(true);
    setError("");
    try {
      const [next, found] = await Promise.all([
        bridge({ type: "status" }),
        bridge({ type: "sources" }),
      ]);
      setStatus(next);
      setSources(found);
      setSelection((previous) =>
        found.some((s) => s.profiles.some((p) => `${s.id}/${p.id}` === previous)) ? previous : "",
      );
    } catch {
      setError("Browser settings could not be read. Reopen Settings and try again.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (active) void refresh();
  }, [active]);
  useEffect(() => {
    if (!active || !bridge || !busy) return;
    let stopped = false;
    const timer = setInterval(() => {
      void bridge({ type: "status" }).then(
        (next) => {
          if (!stopped) setStatus(next);
        },
        () => {
          if (!stopped)
            setError("The desktop stopped responding. Reopen Settings to see the import result.");
        },
      );
    }, 400);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, busy, bridge]);

  async function start() {
    if (!bridge || !selection) return;
    const [sourceId, profileId] = selection.split("/");
    setError("");
    try {
      const next = await bridge({
        type: "import",
        sourceId,
        profileId,
        operationId: crypto.randomUUID(),
      });
      setStatus((previous) => (previous ? { ...previous, import: next } : previous));
    } catch {
      setError("The import could not start. Refresh browser profiles and try again.");
    }
  }
  async function cancel() {
    if (!bridge || !status || status.import.status === "idle") return;
    try {
      const next = await bridge({ type: "cancel", operationId: status.import.operationId });
      setStatus((previous) => (previous ? { ...previous, import: next } : previous));
    } catch {
      setError(
        "Cancellation could not reach the desktop. Reopen Settings to see the import result.",
      );
    }
  }

  const source = sources.find((s) => s.id === selection.split("/")[0]);
  const progress = status?.import;
  const result = progress && "result" in progress ? progress.result : null;
  return (
    <SettingsSection title="Browser sessions" icon={<GlobeIcon />}>
      {!bridge ? (
        <SettingsRow
          title="Open Tot Desktop"
          description="Cookie imports are available on the computer running Tot Desktop."
        />
      ) : (
        <>
          <SettingsRow
            title="Tot on this device"
            description="All Tot browser tabs on this device share one persistent login profile. Other computers keep separate logins."
          />
          {status?.storage.status === "unavailable" && (
            <p role="status" className="text-sm text-destructive">
              {status.storage.message}
            </p>
          )}
          <div className="flex flex-col gap-3">
            <label className="text-sm font-medium" htmlFor="cookie-import-source">
              Import cookies from
            </label>
            <select
              id="cookie-import-source"
              value={selection}
              disabled={busy || loading}
              onChange={(e) => setSelection(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Choose a browser profile</option>
              {sources.map((s) => (
                <optgroup key={s.id} label={s.name}>
                  {s.profiles.map((p) => (
                    <option key={p.id} value={`${s.id}/${p.id}`}>
                      {p.name}
                      {s.unavailable ? " (action needed)" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <p className="text-sm text-muted-foreground">
              Quit the source browser first. This copies cookies once and can replace matching Tot
              cookies. Passwords and passkeys stay in their original store. Some sites require a
              fresh sign-in. Partitioned, container, expired and unsupported encrypted cookies are
              skipped. Cookie values and keys stay on this device.
            </p>
            {source?.unavailable && (
              <p role="status" className="text-sm">
                {importFailureMessage[source.unavailable]}
              </p>
            )}
            {(source?.unavailable === "needsFullDiskAccess" ||
              (progress?.status === "failed" && progress.reason === "needsFullDiskAccess")) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void bridge({ type: "safari-permission" }).catch(() =>
                    setError(
                      "Open System Settings → Privacy & Security → Full Disk Access and allow Tot.",
                    ),
                  );
                }}
              >
                Open Full Disk Access settings
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={
                  !selection ||
                  busy ||
                  loading ||
                  Boolean(source?.unavailable) ||
                  status?.storage.status !== "protected"
                }
                onClick={() => void start()}
              >
                Import cookies
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || loading}
                onClick={() => void refresh()}
              >
                {loading ? "Discovering…" : "Refresh profiles"}
              </Button>
              {busy && (
                <Button variant="outline" size="sm" onClick={() => void cancel()}>
                  Cancel import
                </Button>
              )}
            </div>
            {!loading && !sources.length && (
              <p className="text-sm text-muted-foreground">
                No supported local browser profiles were found. Sign in directly in Tot or refresh
                after opening your browser once.
              </p>
            )}
            <div role="status" aria-live="polite" className="text-sm">
              {progress?.status === "reading" &&
                "Waiting for confirmation or reading the source cookie store…"}
              {progress?.status === "writing" &&
                `Importing ${progress.processed} of ${progress.total} cookies…`}
              {progress?.status === "failed" && importFailureMessage[progress.reason]}
              {progress?.status === "complete" && "Import complete. "}
              {progress?.status === "cancelled" &&
                "Import cancelled. Cookies already copied remain in Tot. "}
              {result && (
                <p>
                  {result.imported} copied, {result.skipped} skipped, {result.failed} rejected.
                  {!result.persisted && " Copies have not been confirmed saved to disk."}
                </p>
              )}
              {result?.warnings.map((reason) => (
                <p key={reason}>{importFailureMessage[reason]}</p>
              ))}
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}
