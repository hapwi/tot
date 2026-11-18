import { useCallback, useEffect, useState } from "react";
import { PlusIcon, RefreshCwIcon, ServerIcon } from "@/components/icons";
import { ApiError, getJson, post } from "@/lib/api";
import { desktopBridge } from "@/lib/workbench-bridge";
import { machineEpoch, subscribeMachines } from "@/lib/machines";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import {
  validateRemoteEndpoint,
  type EnvironmentsView,
  type EnvironmentView,
} from "../../../src/shared/environments";

const READ_ONLY = "Changing worker computers needs a device with chat and control.";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const hostName = (endpoint: string | null) => {
  try {
    return endpoint ? new URL(endpoint).host : "";
  } catch {
    return endpoint ?? "";
  }
};

// Only T3's own approval screen grants access. It returns to this host's /auth/environment/callback.
function openApproval(url: string) {
  const bridge = desktopBridge();
  if (bridge) void bridge.openExternal({ url }).catch(() => window.open(url, "_blank", "noopener"));
  else location.assign(url);
}

function status(env: EnvironmentView, now: number) {
  if (!env.authorized) return { text: "Needs approval", tone: "warn" as const };
  if (env.expiresAt !== null && env.expiresAt < now)
    return { text: "Approval expired", tone: "warn" as const };
  if (!env.connected) return { text: "Offline", tone: "warn" as const };
  return { text: "Connected", tone: "ok" as const };
}

// The grant is a second T3 pairing code (orchestration:read). It lives only in this field until sent.
function LiveUpdates({
  env,
  manage,
  busy,
  send,
}: {
  env: EnvironmentView;
  manage: boolean;
  busy: boolean;
  send: (slot: string, credential: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [credential, setCredential] = useState("");
  const id = `tot-stream-${env.key}`;
  const reason = env.stream?.reason;
  const close = () => {
    setCredential("");
    setOpen(false);
  };
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          Not ready for live updates{reason ? `. ${reason}` : "."}
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !manage}
          title={manage ? undefined : READ_ONLY}
          onClick={() => setOpen(true)}
        >
          Finish live updates
        </Button>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const value = credential;
        close();
        void send(env.key, value);
      }}
    >
      <Field>
        <FieldLabel htmlFor={id} className="text-xs">
          Pairing code
        </FieldLabel>
        <Input
          id={id}
          type="password"
          autoComplete="off"
          value={credential}
          onChange={(event) => setCredential(event.target.value)}
        />
        <FieldDescription>
          In T3 on {env.label}, create a connection pairing code that grants only orchestration
          read, then paste it here. Tot uses it once and doesn’t keep what you type.
        </FieldDescription>
      </Field>
      <div className="flex gap-2">
        <Button size="xs" type="submit" disabled={busy || !credential}>
          Connect live updates
        </Button>
        <Button size="xs" type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function WorkerEnvironments({
  manage,
  onError,
}: {
  manage: boolean;
  onError: (message: string) => void;
}) {
  return <WorkerEnvironmentsContent {...useWorkerEnvironmentsController({ manage, onError })} />;
}

function useWorkerEnvironmentsController({
  manage,
  onError,
}: {
  manage: boolean;
  onError: (message: string) => void;
}) {
  const [view, setView] = useState<EnvironmentsView | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  // The approval link holds no credential; it only works for someone signed in to that T3.
  const [approval, setApproval] = useState<{ slot: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now);

  const load = useCallback(async () => {
    const epoch = machineEpoch();
    try {
      const next = await getJson<EnvironmentsView>("/api/environments");
      if (epoch !== machineEpoch()) return;
      setView(next);
      setUnsupported(false);
      setNow(Date.now());
    } catch (error) {
      if (epoch !== machineEpoch()) return;
      if (error instanceof ApiError && error.status === 404) setUnsupported(true);
      else onError(error instanceof Error ? error.message : "Could not load worker computers.");
    }
    // onError is a reporting callback; a new identity must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Approval happens in T3's own screen, so refresh when this window returns from it.
  useEffect(() => {
    void load();
    const unsubscribe = subscribeMachines(() => {
      setView(null);
      setUnsupported(false);
      setAdding(false);
      setRemoving(null);
      setApproval(null);
      setBusy(false);
      void load();
    });
    const refresh = () => document.visibilityState !== "hidden" && void load();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  async function action(run: () => Promise<void>) {
    if (busy) return;
    const epoch = machineEpoch();
    setBusy(true);
    try {
      await run();
    } catch (error) {
      if (epoch === machineEpoch())
        onError(error instanceof Error ? error.message : "The host did not confirm this change.");
    } finally {
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (epoch === machineEpoch()) setBusy(false);
    }
  }

  async function authorize(slot: string) {
    const epoch = machineEpoch();
    const { url } = await post<{ url: string }>("/api/environments/connect", { slot });
    if (epoch !== machineEpoch()) return;
    setApproval({ slot, url });
    setCopied(false);
    openApproval(url);
  }

  async function copyApproval(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      onError("Copy is unavailable here. Use Authorize on a device signed in to that T3.");
    }
  }

  const approvalHint = (slot: string, name: string) =>
    approval?.slot === slot && (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          Approve in T3 on {name}. If this browser isn’t signed in to it, open the link on a device
          that is.
        </span>
        <Button size="xs" variant="outline" onClick={() => void copyApproval(approval.url)}>
          {copied ? "Copied" : "Copy approval link"}
        </Button>
      </div>
    );

  async function sendStream(slot: string, credential: string) {
    await action(async () => {
      await post("/api/environments/stream", { slot, credential });
      await load();
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    void action(async () => {
      const epoch = machineEpoch();
      const address = validateRemoteEndpoint(endpoint.trim());
      const { slot } = await post<{ slot: string }>("/api/environments/add", {
        endpoint: address,
        label: label.trim(),
      });
      if (epoch !== machineEpoch()) return;
      setAdding(false);
      setLabel("");
      setEndpoint("");
      await load();
      await authorize(slot);
    });
  }

  return {
    action,
    adding,
    approvalHint,
    authorize,
    busy,
    endpoint,
    label,
    load,
    manage,
    now,
    removing,
    sendStream,
    setAdding,
    setEndpoint,
    setLabel,
    setRemoving,
    submit,
    unsupported,
    view,
  };
}

function WorkerEnvironmentsContent({
  action,
  adding,
  approvalHint,
  authorize,
  busy,
  endpoint,
  label,
  load,
  manage,
  now,
  removing,
  sendStream,
  setAdding,
  setEndpoint,
  setLabel,
  setRemoving,
  submit,
  unsupported,
  view,
}: ReturnType<typeof useWorkerEnvironmentsController>) {
  if (unsupported)
    return (
      <SettingsSection title="Where work runs">
        <SettingsRow
          title="Not supported by this host"
          description="Update Tot on the host computer to run work on other computers."
        />
      </SettingsSection>
    );

  // Earlier external T3 work is history, shown with the T3 Code import, never as a worker.
  const owned = view?.projectExecution === "tot";
  const remotes =
    view?.environments.filter((env) => env.kind === "remote" && !env.historical) ?? [];
  const hidden = new Set(view?.environments.map((env) => env.key));
  const pending = view?.pending.filter((entry) => !hidden.has(entry.slot)) ?? [];
  const local = view?.local;
  const localEnv = view?.environments.find((env) => env.kind === "local");
  const readyRemotes = deriveWorkerEnvironmentsContentReadyRemotes(remotes);

  return (
    <SettingsSection
      title="Where work runs"
      description={
        owned
          ? "New project work runs on this Tot host with Tot’s own backend."
          : "Computers running T3 that Tot can send project work to."
      }
      action={
        <div className="flex items-center gap-1">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh worker computers"
            disabled={busy}
            onClick={() =>
              void action(async () => {
                if (manage) await post("/api/environments/discover", {});
                await load();
              })
            }
          >
            <RefreshCwIcon />
          </Button>
          {!owned && (
            <Button
              size="sm"
              variant="outline"
              aria-label="Add computer"
              disabled={!manage}
              title={manage ? undefined : READ_ONLY}
              onClick={() => setAdding((value) => !value)}
            >
              <PlusIcon data-icon="inline-start" />
              Add
            </Button>
          )}
        </div>
      }
    >
      {!manage && <SettingsRow title="View only" description={READ_ONLY} />}

      {local && (
        <WorkerEnvironmentsContentSettingsRow
          sectionState={{ local, localEnv, readyRemotes, owned, busy, manage, action, load }}
        />
      )}

      {adding && manage && !owned && (
        <form className="flex flex-col gap-3 px-4 py-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="tot-worker-label">Name</FieldLabel>
              <Input
                id="tot-worker-label"
                value={label}
                maxLength={64}
                placeholder="My Mac"
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="tot-worker-endpoint">T3 address</FieldLabel>
              <Input
                id="tot-worker-endpoint"
                type="url"
                required
                value={endpoint}
                placeholder="https://my-mac.tailnet.ts.net"
                onChange={(event) => setEndpoint(event.target.value)}
              />
            </Field>
          </div>
          <FieldDescription>
            Use that computer’s T3 HTTPS address, such as its Tailscale name, then approve Tot
            there.
          </FieldDescription>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={busy || !endpoint.trim()}>
              Add and authorize
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {!view && <SettingsRow title="Loading…" />}
      {view && owned && (
        <SettingsRow
          title="Other computers"
          description="Sending new project work to another computer isn’t supported yet. To follow another computer’s work, link its Tot host below."
        />
      )}
      {view && !owned && !remotes.length && !pending.length && (
        <SettingsRow
          title="No other computers"
          description="Add a computer running T3 to send project work there. Chat stays in this one Tot conversation."
        />
      )}

      {!owned &&
        pending.map((entry) => (
          <SettingsRow
            key={entry.slot}
            title={entry.label}
            description={`${hostName(entry.endpoint)} · ${entry.expired ? "Approval expired" : "Needs approval"}`}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !manage}
                title={manage ? undefined : READ_ONLY}
                onClick={() => void action(() => authorize(entry.slot))}
              >
                Authorize
              </Button>
            }
          >
            {approvalHint(entry.slot, entry.label)}
          </SettingsRow>
        ))}

      {remotes.map((env) => {
        const state = owned
          ? { text: "Existing runs only", tone: "warn" as const }
          : status(env, now);
        const needsApproval =
          status(env, now).text !== "Connected" && (!owned || env.workCount > 0);
        const confirming = removing === env.key;
        return (
          <SettingsRow
            key={env.key}
            title={
              <span className="flex items-center gap-2">
                <span className="truncate">{env.label}</span>
                <Badge variant={state.tone === "ok" ? "secondary" : "outline"}>{state.text}</Badge>
              </span>
            }
            description={[
              hostName(env.endpoint),
              env.connected && plural(env.projectCount, "project"),
              env.version && `T3 ${env.version}`,
              env.stream?.authenticated && "Live updates on",
              env.workCount > 0 && plural(env.workCount, "saved run"),
              !owned && !env.enabled && "Off for new work",
            ]
              .filter(Boolean)
              .join(" · ")}
            control={
              <>
                {needsApproval && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !manage}
                    title={manage ? undefined : READ_ONLY}
                    onClick={() => void action(() => authorize(env.key))}
                  >
                    {env.authorized ? "Reauthorize" : "Authorize"}
                  </Button>
                )}
                {!owned && (
                  <Switch
                    aria-label={`Run new project work on ${env.label}`}
                    checked={env.enabled}
                    disabled={busy || !manage}
                    title={manage ? undefined : READ_ONLY}
                    onCheckedChange={(enabled) =>
                      void action(async () => {
                        await post("/api/environments/enable", { slot: env.key, enabled });
                        await load();
                      })
                    }
                  />
                )}
              </>
            }
          >
            {needsApproval && approvalHint(env.key, env.label)}
            {!owned && env.unavailable && (
              <p className="text-xs text-destructive">{env.unavailable}</p>
            )}
            {!owned &&
              env.authorized &&
              env.connected &&
              env.stream &&
              !env.stream.authenticated && (
                <LiveUpdates env={env} manage={manage} busy={busy} send={sendStream} />
              )}
            {manage &&
              (env.workCount > 0 ? (
                <p className="text-xs text-muted-foreground">
                  This computer has saved work, so it can’t be removed. Turn it off to stop new work
                  going there.
                </p>
              ) : confirming ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    Remove {env.label} from Tot? Its approval is forgotten.
                  </span>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await post("/api/environments/remove", { slot: env.key });
                        setRemoving(null);
                        await load();
                      })
                    }
                  >
                    Remove
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setRemoving(null)}>
                    Keep
                  </Button>
                </div>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  className="self-start text-muted-foreground"
                  onClick={() => setRemoving(env.key)}
                >
                  Remove…
                </Button>
              ))}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

function deriveWorkerEnvironmentsContentReadyRemotes(
  remotes: EnvironmentView[],
): EnvironmentView[] {
  return remotes.filter((env) => env.enabled && env.connected && !env.unavailable);
}

function WorkerEnvironmentsContentSettingsRow({
  sectionState,
}: {
  sectionState: {
    local: NonNullable<Parameters<typeof WorkerEnvironmentsContent>[0]["view"]>["local"];
    localEnv: EnvironmentView | undefined;
    readyRemotes: ReturnType<typeof deriveWorkerEnvironmentsContentReadyRemotes>;
    owned: boolean;
    busy: Parameters<typeof WorkerEnvironmentsContent>[0]["busy"];
    manage: Parameters<typeof WorkerEnvironmentsContent>[0]["manage"];
    action: Parameters<typeof WorkerEnvironmentsContent>[0]["action"];
    load: Parameters<typeof WorkerEnvironmentsContent>[0]["load"];
  };
}) {
  const { local, localEnv, readyRemotes, owned, busy, manage, action, load } = sectionState;
  if (!local) return null;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-3">
          <span className="tot-card-tile size-8">
            <ServerIcon className="size-4" />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">This Tot host</span>
              <Badge variant={local.enabled ? "secondary" : "outline"}>
                {local.enabled ? "Runs new work" : "Paused"}
              </Badge>
            </span>
            <span className="truncate text-xs font-normal text-muted-foreground">
              {[
                localEnv && plural(localEnv.projectCount, "project"),
                localEnv?.version && `${owned ? "Tot backend" : "T3"} ${localEnv.version}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </span>
      }
      description={
        local.enabled
          ? owned
            ? undefined
            : "Turn off to use only the computers below; existing runs stay here."
          : owned
            ? "New project work is paused. Turn this back on to start project work; existing runs stay here."
            : readyRemotes.length
              ? "Off. New project work runs only on the computers below. Tot Chat and existing runs stay here."
              : "Off. Turn on a connected computer below before starting new project work."
      }
      control={
        <Switch
          aria-label="Run new project work on the Tot host"
          checked={local.enabled}
          disabled={busy || !manage}
          title={manage ? undefined : READ_ONLY}
          onCheckedChange={(enabled) =>
            void action(async () => {
              await post("/api/environments/local", { enabled });
              await load();
            })
          }
        />
      }
    />
  );
}
