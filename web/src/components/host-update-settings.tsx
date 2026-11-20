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
import { share } from "@/state/share";
import { Spinner } from "@/components/ui/spinner";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { HostRecoverySettings } from "@/components/host-recovery-settings";
import type { HostUpdateView } from "../../../desktop/host-update-client";
import { useDesktopUpdates } from "@/hooks/use-desktop-updates";
import { hostedHere } from "@/lib/update-everything";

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
  const [busy, setBusy] = useState<"check" | "start" | false>(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const revision = useRef(0);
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
    }
  }, [instanceId, backendVersion, appVersion]);
  const updating = Boolean(view?.request && !["completed", "error"].includes(view.request.phase));
  useEffect(() => {
    if (!pageActive || updating) return;
    void check();
    const timer = setInterval(() => void check(), 60000);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      checkId.current += 1;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [pageActive, updating, check]);
  useEffect(() => {
    if (!pageActive && !updating) return;
    let mounted = true;
    const epoch = machineEpoch();
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      const reading = revision.current;
      try {
        const next = await getJson<HostUpdateView>("/api/host-app-update", {
          signal: AbortSignal.timeout(8000),
          cache: "no-store",
        });
        if (!mounted || machineEpoch() !== epoch || reading !== revision.current) return;
        setView((previous) => share(previous, next));
        setConnectionError(null);
        const key = machineStorageKey("tot:host-update-pending");
        try {
          const pending = JSON.parse(sessionStorage.getItem(key) ?? "null");
          if (pending && completedHostUpdate(next, pending.id, pending.instanceId)) {
            sessionStorage.removeItem(key);
            window.location.reload();
          } else if (
            next.request &&
            !["completed", "error"].includes(next.request.phase) &&
            (pending?.id !== next.request.id || pending?.instanceId !== next.instanceId)
          ) {
            sessionStorage.setItem(
              key,
              JSON.stringify({ id: next.request.id, instanceId: next.instanceId }),
            );
          } else if (next.request?.phase === "error") sessionStorage.removeItem(key);
        } catch {
          /* Storage may be disabled; the verified completion remains visible. */
        }
      } catch (error) {
        if (mounted && machineEpoch() === epoch && reading === revision.current)
          setConnectionError(
            error instanceof ApiError && [401, 403].includes(error.status)
              ? "Your connection no longer has access. Reconnect or sign in to this Tot host."
              : "Cannot reach the hosting computer. Reconnecting…",
          );
      } finally {
        loading = false;
      }
    };
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await load();
      if (mounted) timer = setTimeout(() => void tick(), updating ? 1000 : 10000);
    };
    void tick();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [pageActive, updating]);
  // Report what the host can update to, so the page can offer one combined update.
  useOfferReport(
    onOffer,
    offered && view && !updating
      ? { version: offered, instanceId: view.instanceId }
      : null,
  );
  if (!view)
    return (
      <SettingsSection title="Hosting computer">
        <SettingsRow
          title="Tot"
          description={<span role="status">{connectionError ?? "Reading host version…"}</span>}
        />
      </SettingsSection>
    );
  const progress =
    updating && !connectionError && view.available && view.request?.phase === "downloading"
      ? view.request.progress
      : undefined;
  const measured = typeof progress === "number" && Number.isFinite(progress);
  // Answer the press at once: the host can take a while to accept the request.
  const starting = busy === "start" && !updating;
  const message = starting
    ? `Asking the hosting computer to start the update to ${offered}…`
    : hostUpdateMessage(view, connectionError, offered);
  const action = async () => {
    if (busy) return;
    const epoch = machineEpoch();
    setBusy(offered ? "start" : "check");
    try {
      if (offered) {
        const next = await post<HostUpdateView>(
          "/api/host-app-update",
          {
            version: offered,
            latest: true,
            instanceId: view.instanceId,
          },
          AbortSignal.timeout(15000),
        );
        if (machineEpoch() === epoch) {
          revision.current++;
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
      <DesktopOfferCheck offered={pageActive && !updating ? offered : null} />
      <SettingsRow
        title={hostUpdateVersion(view)}
        description={
          <>
            <span className="flex items-center gap-2" role="status">
              {((updating && !measured) || starting) && (
                <Spinner aria-hidden="true" className="size-3 motion-reduce:animate-none" />
              )}
              {message}
            </span>
            {(offered || updating) && !connectionError && (
              <span className="block text-muted-foreground">
                Tot restarts on the hosting computer to finish. This window reconnects and reloads
                on its own.
              </span>
            )}
            {!updating && checkError && <span role="alert">{checkError}</span>}
          </>
        }
        control={
          measured ? (
            <span className="text-sm font-medium tabular-nums">{progress}%</span>
          ) : manage && !updating ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!view.available}
              aria-disabled={busy ? true : undefined}
              className={busy ? "cursor-progress opacity-80" : undefined}
              onClick={() => void action()}
            >
              {busy && <Spinner aria-hidden="true" />}
              {busy === "start"
                ? "Starting update…"
                : busy === "check"
                  ? "Checking…"
                  : offered
                    ? `Update to ${offered}`
                    : "Check for updates"}
            </Button>
          ) : null
        }
      >
        {measured && (
          <div
            role="progressbar"
            aria-label="Host update download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            className="h-1 overflow-hidden rounded-full bg-foreground/10"
          >
            <div
              className="h-full rounded-full bg-foreground/75 transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
      </SettingsRow>
      <HostRecoverySettings
        key={view.instanceId}
        instanceId={view.instanceId}
        active={pageActive}
        updating={updating}
        manage={manage}
      />
    </SettingsSection>
  );
}

/**
 * On the hosting computer this app is the host, so an update found here is also this app's update.
 * Ask the app's own updater once per offered version, so the header button shows it right away
 * instead of after the next background check.
 */
function DesktopOfferCheck({ offered }: { offered: string | null }) {
  const { supported, state, run } = useDesktopUpdates();
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!offered || !supported || !state || !hostedHere() || asked.current === offered) return;
    if (state.version === offered && state.phase !== "error") return;
    if (!["idle", "current", "error", "available", "ready"].includes(state.phase)) return;
    asked.current = offered;
    void run("check");
  }, [offered, supported, state, run]);
  return null;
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
