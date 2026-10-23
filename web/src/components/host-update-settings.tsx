import { useEffect, useState } from "react";
import { getJson, post } from "@/lib/api";
import { machineEpoch } from "@/lib/machines";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import type { HostUpdateView } from "../../../desktop/host-update-client";

export function HostUpdateSettings({
  manage,
  onError,
}: {
  manage: boolean;
  onError: (message: string) => void;
}) {
  const [view, setView] = useState<HostUpdateView | null>(null);
  const [offered, setOffered] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    const epoch = machineEpoch();
    const load = () =>
      getJson<HostUpdateView>("/api/host-app-update")
        .then((next) => {
          if (mounted && machineEpoch() === epoch) setView(next);
        })
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);
  if (!view) return null;
  const active = view.request && !["completed", "error"].includes(view.request.phase);
  const action = async () => {
    if (busy) return;
    const epoch = machineEpoch();
    setBusy(true);
    try {
      if (offered) {
        const next = await post<HostUpdateView>("/api/host-app-update", {
          version: offered,
          instanceId: view.instanceId,
        });
        if (machineEpoch() === epoch) {
          setView(next);
          setOffered(null);
        }
      } else {
        const release = await getJson<{ version: string | null }>(
          `/api/desktop-updates?current=${encodeURIComponent(view.backendVersion)}`,
        );
        if (machineEpoch() !== epoch) return;
        if (
          release.version &&
          (release.version !== view.backendVersion || release.version !== view.appVersion)
        )
          setOffered(release.version);
      }
    } catch (error) {
      if (machineEpoch() === epoch)
        onError(error instanceof Error ? error.message : "The host update did not start.");
    } finally {
      if (machineEpoch() === epoch) setBusy(false);
    }
  };
  return (
    <SettingsSection title="Tot updates">
      <SettingsRow
        title="Hosting app and backend"
        description={
          <>
            <span className="block">
              App {view.appVersion ?? "not connected"} · Backend {view.backendVersion}
            </span>
            <span className="block">
              {active
                ? `Updating to ${view.request!.version}. Tot will reconnect after the hosting computer restarts its app and backend.`
                : view.request?.phase === "error"
                  ? view.request.error
                  : !view.available
                    ? "Open Tot on the hosting computer to enable coordinated updates."
                    : "Update the hosting app and backend together. Active work is allowed to finish first."}
            </span>
            {offered && <span className="block">Version {offered} is available.</span>}
          </>
        }
        control={
          manage && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || Boolean(active) || !view.available}
              onClick={() => void action()}
            >
              {(busy || active) && (
                <Spinner
                  aria-label="Tot update in progress"
                  className="motion-reduce:animate-none"
                />
              )}
              {active ? "Updating Tot" : offered ? "Update hosting computer" : "Check for updates"}
            </Button>
          )
        }
      />
    </SettingsSection>
  );
}
