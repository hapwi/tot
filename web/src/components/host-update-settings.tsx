import { useEffect, useState } from "react";
import { ServerIcon } from "lucide-react";
import { getJson, post } from "@/lib/api";
import {
  completedHostUpdate,
  hostUpdateMessage,
  hostUpdateVersion,
} from "@/lib/host-update-status";
import { machineEpoch, machineStorageKey } from "@/lib/machines";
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
  const [connectionError, setConnectionError] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    const epoch = machineEpoch();
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const next = await getJson<HostUpdateView>("/api/host-app-update", {
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        });
        if (!mounted || machineEpoch() !== epoch) return;
        setView(next);
        setConnectionError(null);
        const key = machineStorageKey("tot:host-update-pending");
        try {
          const pending = JSON.parse(sessionStorage.getItem(key) ?? "null");
          if (pending && completedHostUpdate(next, pending.id, pending.instanceId)) {
            sessionStorage.removeItem(key);
            window.location.reload();
          } else if (next.request && !["completed", "error"].includes(next.request.phase)) {
            sessionStorage.setItem(
              key,
              JSON.stringify({ id: next.request.id, instanceId: next.instanceId }),
            );
          } else if (next.request?.phase === "error") sessionStorage.removeItem(key);
        } catch {
          /* Storage may be disabled; the verified completion remains visible. */
        }
      } catch {
        if (mounted && machineEpoch() === epoch)
          setConnectionError(
            "Cannot reach the hosting computer. The update request is retained; reconnecting to check its result…",
          );
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);
  if (!view)
    return connectionError ? (
      <SettingsSection title="Hosting computer" icon={<ServerIcon />}>
        <SettingsRow title="Tot" description={<span role="status">{connectionError}</span>} />
      </SettingsSection>
    ) : null;
  const active = view.request && !["completed", "error"].includes(view.request.phase);
  const action = async () => {
    if (busy) return;
    const epoch = machineEpoch();
    setBusy(true);
    try {
      if (offered) {
        const next = await post<HostUpdateView>(
          "/api/host-app-update",
          {
            version: offered,
            instanceId: view.instanceId,
          },
          AbortSignal.timeout(15000),
        );
        if (machineEpoch() === epoch) {
          setView(next);
          setOffered(null);
          if (next.request && !["completed", "error"].includes(next.request.phase)) {
            try {
              sessionStorage.setItem(
                machineStorageKey("tot:host-update-pending"),
                JSON.stringify({ id: next.request.id, instanceId: next.instanceId }),
              );
            } catch {}
          }
        }
      } else {
        const release = await getJson<{ version: string | null }>(
          `/api/desktop-updates?current=${encodeURIComponent(view.backendVersion)}`,
          { signal: AbortSignal.timeout(15000) },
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
    <SettingsSection title="Hosting computer" icon={<ServerIcon />}>
      <SettingsRow
        title={hostUpdateVersion(view)}
        description={
          <>
            <span className="block" role="status">
              {hostUpdateMessage(view, connectionError)}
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
              {(busy || (active && view.available && !connectionError)) && (
                <Spinner
                  aria-label="Tot update in progress"
                  className="motion-reduce:animate-none"
                />
              )}
              {active
                ? !view.available || connectionError
                  ? "Waiting for host"
                  : "Updating Tot"
                : offered
                  ? `Update to ${offered}`
                  : "Check for updates"}
            </Button>
          )
        }
      />
    </SettingsSection>
  );
}
