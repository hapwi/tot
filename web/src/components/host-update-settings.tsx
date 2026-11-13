import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getJson, post } from "@/lib/api";
import {
  completedHostUpdate,
  hostUpdateMessage,
  hostUpdateOffer,
  hostUpdateVersion,
} from "@/lib/host-update-status";
import { machineEpoch, machineStorageKey } from "@/lib/machines";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { HostRecoverySettings } from "@/components/host-recovery-settings";
import type { HostUpdateView } from "../../../desktop/host-update-client";

export function HostUpdateSettings({
  manage,
  active: pageActive,
  onError,
  onOffer,
}: {
  manage: boolean;
  active: boolean;
  onError: (message: string) => void;
  /** The release the host can update to, for a combined "Update everything". */
  onOffer?: (offer: { version: string; instanceId: string } | null) => void;
}) {
  const [view, setView] = useState<HostUpdateView | null>(null);
  const [offered, setOffered] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const checkId = useRef(0);
  const instanceId = view?.instanceId;
  const backendVersion = view?.backendVersion;
  const appVersion = view?.appVersion;
  const check = useCallback(async () => {
    if (!instanceId || !backendVersion) return;
    const id = ++checkId.current;
    const epoch = machineEpoch();
    const current = () => checkId.current === id && machineEpoch() === epoch;
    setChecking(true);
    try {
      const release = await getJson<{ available: boolean; version: string | null }>(
        `/api/desktop-updates?current=${encodeURIComponent(backendVersion)}`,
        { signal: AbortSignal.timeout(15000), cache: "no-store" },
      );
      if (!current()) return;
      setOffered(hostUpdateOffer({ backendVersion, appVersion: appVersion ?? null }, release));
      setCheckError(null);
    } catch (error) {
      if (current())
        setCheckError(error instanceof Error ? error.message : "The update check failed.");
    } finally {
      if (current()) setChecking(false);
    }
  }, [instanceId, backendVersion, appVersion]);
  useEffect(() => {
    if (!pageActive) return;
    void check();
    const timer = setInterval(() => void check(), 60000);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      checkId.current += 1;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [pageActive, check]);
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
      } catch (error) {
        if (mounted && machineEpoch() === epoch)
          setConnectionError(
            error instanceof ApiError && [401, 403].includes(error.status)
              ? "Your connection no longer has access. Reconnect or sign in to this Tot host."
              : "Cannot reach the hosting computer. Reconnecting…",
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
  // Report what the host can update to, so the page can offer one combined update.
  useOfferReport(
    onOffer,
    offered && view && !view.request?.phase.match(/queued|downloading|installing/)
      ? { version: offered, instanceId: view.instanceId }
      : null,
  );
  if (!view)
    return connectionError ? (
      <SettingsSection title="Hosting computer">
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
        await check();
      }
    } catch (error) {
      if (machineEpoch() === epoch)
        onError(error instanceof Error ? error.message : "The host update did not start.");
    } finally {
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (machineEpoch() === epoch) setBusy(false);
    }
  };
  return (
    <SettingsSection title="Hosting computer">
      <SettingsRow
        title={hostUpdateVersion(view)}
        description={
          <>
            <span className="block" role="status">
              {hostUpdateMessage(view, connectionError, offered)}
            </span>
            {!active && checking && <span className="block">Checking for updates…</span>}
            {checkError && (
              <span className="block" role="alert">
                {checkError}
              </span>
            )}
          </>
        }
        control={
          manage && (
            <HostUpdateSettingsButton
              sectionState={{ busy, checking, active, view, action, connectionError, offered }}
            />
          )
        }
      />
      <HostRecoverySettings
        key={view.instanceId}
        instanceId={view.instanceId}
        active={pageActive}
        updating={Boolean(active)}
        manage={manage}
      />
    </SettingsSection>
  );
}

function useOfferReport(
  onOffer: ((offer: { version: string; instanceId: string } | null) => void) | undefined,
  offer: { version: string; instanceId: string } | null,
) {
  const key = offer ? `${offer.version}:${offer.instanceId}` : "";
  useEffect(() => {
    onOffer?.(
      key ? { version: key.split(":")[0], instanceId: key.slice(key.indexOf(":") + 1) } : null,
    );
  }, [onOffer, key]);
}

function HostUpdateSettingsButton({
  sectionState,
}: {
  sectionState: {
    busy: boolean;
    checking: boolean;
    active: boolean | null;
    view: HostUpdateView;
    action: () => Promise<void>;
    connectionError: string | null;
    offered: string | null;
  };
}) {
  const { busy, checking, active, view, action, connectionError, offered } = sectionState;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || checking || Boolean(active) || !view.available}
      onClick={() => void action()}
    >
      {(busy || checking || (active && view.available && !connectionError)) && (
        <Spinner aria-label="Tot update in progress" className="motion-reduce:animate-none" />
      )}
      {active
        ? !view.available || connectionError
          ? "Waiting for host"
          : "Updating Tot"
        : offered
          ? `Update to ${offered}`
          : "Check for updates"}
    </Button>
  );
}
