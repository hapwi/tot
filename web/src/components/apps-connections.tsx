import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  LinkIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { AppsConnections as ProviderPlugins } from "@/components/provider-plugins";
import { AppIcon } from "@/components/app-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getJson, post } from "@/lib/api";
import { machineEpoch } from "@/lib/machines";
import { connectionRows, connectionStatus, type ConnectionRow } from "@/lib/app-connections";
import {
  sessionKey,
  type AppConnectionView,
  type AppConnectionsView,
} from "../../../src/shared/app-connections.ts";

type Props = Parameters<typeof ProviderPlugins>[0];
type Target = { kind: "custom" } | { kind: "app"; row: ConnectionRow };
const endpoint = "/api/app-connections";
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "This connection is unavailable. Try again.";

export function AppsConnections(props: Props) {
  const [section, setSection] = useState("connections");
  useEffect(() => {
    if (props.instanceId) setSection("plugins");
  }, [props.instanceId]);
  return (
    <Tabs value={section} onValueChange={setSection} className="gap-5">
      <TabsList aria-label="Apps settings">
        <TabsTrigger value="connections">Connections</TabsTrigger>
        <TabsTrigger value="plugins">Provider plugins</TabsTrigger>
      </TabsList>
      <TabsContent value="connections">
        <SharedConnections active={props.active && section === "connections"} />
      </TabsContent>
      <TabsContent value="plugins">
        <ProviderPlugins {...props} active={props.active && section === "plugins"} />
      </TabsContent>
    </Tabs>
  );
}

function SharedConnections({ active }: { active: boolean }) {
  const [view, setView] = useState<AppConnectionsView | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [target, setTarget] = useState<Target | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const epoch = machineEpoch();
  const refresh = useCallback(async () => {
    const ticket = ++request.current,
      started = machineEpoch();
    setLoading(true);
    setError("");
    try {
      const next = await getJson<AppConnectionsView>(endpoint);
      if (ticket === request.current && started === machineEpoch()) {
        setView(next);
        return next;
      }
    } catch (cause) {
      if (ticket === request.current && started === machineEpoch()) setError(messageOf(cause));
    } finally {
      if (ticket === request.current && started === machineEpoch()) setLoading(false);
    }
    return null;
  }, []);
  useEffect(() => {
    setView(null);
    setTarget(null);
    request.current++;
    if (active) void refresh();
    return () => {
      request.current++;
    };
  }, [active, epoch, refresh]);
  useEffect(() => {
    if (!active) return;
    const focus = () => {
      void refresh();
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [active, refresh]);
  const groups = view ? connectionRows(view, query, category) : [];
  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-medium">Your apps, available to your agents</h3>
          <p className="max-w-lg text-sm text-muted-foreground">
            Connect once on this Tot host. Choose which conversations can use each app.
          </p>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh connections"
          onClick={() => {
            void refresh();
          }}
          disabled={loading}
        >
          <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-40 flex-1">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground"
          />
          <Input
            className="pl-9"
            aria-label="Search apps and connections"
            placeholder="Search apps…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button variant="outline" onClick={() => setTarget({ kind: "custom" })} disabled={!view}>
          <PlusIcon />
          Custom connection
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="App categories">
        {[
          "All",
          "Popular",
          "Developer tools",
          "Productivity",
          ...(view?.connections.some((row) => !row.presetId) ? ["Custom"] : []),
        ].map((value) => (
          <Button
            key={value}
            size="sm"
            variant={category === value ? "secondary" : "ghost"}
            aria-pressed={category === value}
            onClick={() => setCategory(value)}
          >
            {value}
          </Button>
        ))}
      </div>
      {error && (
        <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">
          <p>{error}</p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void refresh();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {!view && loading && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Loading connections…
        </p>
      )}
      {view && groups.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No apps match this search. Try another name or category.
        </p>
      )}
      {groups.map((group) => (
        <section key={group.title} className="space-y-2" aria-label={group.title}>
          <h4 className="text-xs font-medium text-muted-foreground">
            {group.title} <span className="ml-1 tabular-nums">{group.rows.length}</span>
          </h4>
          <ul className="divide-y divide-border/60">
            {group.rows.map((row) => (
              <li key={row.key} className="flex min-w-0 items-center gap-3 py-3">
                <AppIcon icon={row.icon} name={row.name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{row.name}</p>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{row.description}</p>
                  {row.connection && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                      {row.connection.status === "connected" && (
                        <CheckIcon aria-hidden className="size-3 text-emerald-500" />
                      )}
                      {connectionStatus(row.connection)}
                      {row.connection.status === "connected"
                        ? ` · ${row.connection.grants.length} conversation${row.connection.grants.length === 1 ? "" : "s"}`
                        : ""}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant={row.connection?.status === "connected" ? "ghost" : "outline"}
                  onClick={() => setTarget({ kind: "app", row })}
                >
                  {row.connection?.status === "connected"
                    ? "Manage"
                    : row.connection && row.connection.status !== "disconnected"
                      ? "Reconnect"
                      : "Connect"}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Tools follow your agent’s approval settings. Provider plugins keep their own setup and
        sign-in.
      </p>
      {target && view && (
        <ConnectionSetup
          key={target.kind === "custom" ? "custom" : target.row.key}
          target={target}
          view={view}
          refresh={refresh}
          close={() => setTarget(null)}
        />
      )}
    </div>
  );
}

function ConnectionSetup({
  target,
  view,
  refresh,
  close,
}: {
  target: Target;
  view: AppConnectionsView;
  refresh: () => Promise<AppConnectionsView | null>;
  close: () => void;
}) {
  const row = target.kind === "app" ? target.row : null;
  const initial = row?.connection;
  const [phase, setPhase] = useState<"review" | "checking" | "signin" | "access">(
    initial?.status === "connected" ? "access" : "review",
  );
  const [connection, setConnection] = useState<AppConnectionView | null>(initial ?? null);
  const [name, setName] = useState(row?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? row?.preset?.url ?? "");
  const [ownApp, setOwnApp] = useState(Boolean(row?.preset?.ownApp));
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useRef(initial?.id ?? null);
  const mounted = useRef(true);
  const cancelling = useRef(false);
  const epoch = useRef(machineEpoch());
  const keep = useRef(Boolean(initial));
  const alive = () => mounted.current && !cancelling.current && epoch.current === machineEpoch();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!keep.current && id.current && epoch.current === machineEpoch())
        void post(`${endpoint}/disconnect`, { id: id.current })
          .then(() => refresh())
          .catch(() => {});
    };
  }, [refresh]);
  async function dismiss() {
    if (cancelling.current) return;
    if (!keep.current && id.current) {
      cancelling.current = true;
      setBusy(true);
      setError("");
      try {
        await post(`${endpoint}/disconnect`, { id: id.current });
        id.current = null;
        keep.current = true;
        await refresh();
      } catch {
        if (mounted.current && epoch.current === machineEpoch()) {
          setError("Cancellation could not be confirmed. Retry Cancel before finishing sign-in.");
          setBusy(false);
        }
        cancelling.current = false;
        return;
      }
    }
    close();
  }

  async function begin() {
    if (busy) return;
    setBusy(true);
    setError("");
    setPhase("checking");
    keep.current = false;
    try {
      if (!id.current) {
        const created = await post<AppConnectionView>(
          `${endpoint}/create`,
          row?.preset ? { presetId: row.preset.id } : { name, url },
        );
        id.current = created.id;
        if (!alive()) {
          if (epoch.current === machineEpoch())
            await post(`${endpoint}/disconnect`, { id: created.id });
          return;
        }
      }
      const result = await post<{ connection: AppConnectionView; authorizationUrl: string | null }>(
        `${endpoint}/connect`,
        { id: id.current, ...(ownApp && clientId ? { clientId, clientSecret } : {}) },
      );
      if (!alive()) return;
      setClientSecret("");
      setConnection(result.connection);
      setAuthorizationUrl(result.authorizationUrl);
      if (result.connection.status === "connected") {
        keep.current = true;
        setPhase("access");
      } else if (result.authorizationUrl) setPhase("signin");
      else {
        setPhase("review");
        setOwnApp(true);
        setError(result.connection.detail);
      }
      await refresh();
    } catch (cause) {
      if (alive()) {
        setError(messageOf(cause));
        setPhase("review");
      }
    } finally {
      if (alive()) setBusy(false);
    }
  }
  async function check() {
    setBusy(true);
    setError("");
    const latest = await refresh();
    if (!alive()) return;
    const updated = latest?.connections.find((item) => item.id === id.current);
    if (updated?.status === "connected") {
      setConnection(updated);
      keep.current = true;
      setPhase("access");
    } else setError(updated?.detail ?? "Connection status could not be refreshed.");
    setBusy(false);
  }
  async function grant(session: AppConnectionsView["sessions"][number], allowed: boolean) {
    if (!connection || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await post<AppConnectionView>(`${endpoint}/grant`, {
        id: connection.id,
        environmentId: session.environmentId,
        threadId: session.threadId,
        providerInstanceId: session.providerInstanceId,
        allowed,
      });
      if (alive()) setConnection(updated);
      await refresh();
    } catch (cause) {
      if (alive()) setError(messageOf(cause));
    } finally {
      if (alive()) setBusy(false);
    }
  }
  async function disconnect() {
    if (!id.current) return;
    setBusy(true);
    setError("");
    try {
      await post(`${endpoint}/disconnect`, { id: id.current });
      id.current = null;
      keep.current = true;
      await refresh();
      close();
    } catch (cause) {
      if (alive()) {
        setError(messageOf(cause));
        setBusy(false);
      }
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void dismiss();
      }}
    >
      <DialogContent className="max-h-[min(42rem,calc(100dvh-2rem))] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <div className="mb-2 flex items-center gap-3">
            <AppIcon icon={row?.icon ?? null} name={name || "Custom"} />
            <LinkIcon aria-hidden className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">Tot</span>
          </div>
          <DialogTitle>{phase === "access" ? name : `Connect ${name || "an app"}`}</DialogTitle>
          <DialogDescription>
            {phase === "access"
              ? "Choose which conversations can use this connection."
              : phase === "signin"
                ? "Finish signing in in your browser, then check the connection."
                : "Connect this service to your Tot host. Agent access stays off until you choose it."}
          </DialogDescription>
        </DialogHeader>
        {phase === "review" && (
          <form
            id="app-connection-setup"
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void begin();
            }}
          >
            {!row?.preset && (
              <>
                <label className="block space-y-1 text-xs font-medium">
                  Name
                  <Input
                    required
                    maxLength={80}
                    autoComplete="off"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={Boolean(initial)}
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium">
                  Service address
                  <Input
                    required
                    type="url"
                    placeholder="https://service.example/mcp"
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    disabled={Boolean(initial)}
                  />
                </label>
              </>
            )}
            <div className="rounded-lg bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
              <p className="break-all font-medium text-foreground">
                {url || "Public HTTPS services"}
              </p>
              <p className="mt-2">
                This service may read or change data when your agent uses its tools. You choose the
                conversations that receive access.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={ownApp}
                onChange={(event) => setOwnApp(event.target.checked)}
              />
              Use my own OAuth app
            </label>
            {ownApp && (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Use this redirect URL in your OAuth app.
                </p>
                <p className="break-all rounded-md border px-2 py-2 font-mono text-xs select-all">
                  {view.callbackUrl}
                </p>
                <label className="block space-y-1 text-xs font-medium">
                  Client ID
                  <Input
                    required
                    value={clientId}
                    autoComplete="off"
                    onChange={(event) => setClientId(event.target.value)}
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium">
                  Client secret{" "}
                  <span className="font-normal text-muted-foreground">if required</span>
                  <Input
                    type="password"
                    value={clientSecret}
                    autoComplete="new-password"
                    onChange={(event) => setClientSecret(event.target.value)}
                  />
                </label>
              </div>
            )}
          </form>
        )}
        {phase === "checking" && (
          <p role="status" className="flex items-center gap-2 py-5 text-sm text-muted-foreground">
            <Spinner />
            Checking the service and preparing sign-in…
          </p>
        )}
        {phase === "signin" && (
          <div className="space-y-3">
            <Button asChild>
              <a href={authorizationUrl ?? undefined} target="_blank" rel="noopener noreferrer">
                Continue to sign-in
                <ArrowUpRightIcon />
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">
              Sign-in expires after 10 minutes. Cancel closes this attempt and removes its saved
              credentials.
            </p>
          </div>
        )}
        {phase === "access" && connection && (
          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckIcon aria-hidden className="size-3.5 text-emerald-500" />
              {connectionStatus(connection)} · {connection.toolCount} tools
            </p>
            <p className="text-xs text-muted-foreground">
              Access applies to the exact conversation and provider you select. Existing agents may
              need a new provider session to refresh their tools. Disconnect removes this host’s
              saved credentials and conversation access.
            </p>
            {view.sessionError && (
              <p role="alert" className="text-xs text-destructive">
                {view.sessionError}
              </p>
            )}
            {view.sessions.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No compatible conversations are available yet. Start a Tot or project conversation,
                then refresh this page.
              </p>
            )}
            <ul className="divide-y">
              {view.sessions.map((session) => (
                <li key={sessionKey(session)} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{session.title}</p>
                    <p className="break-all text-xs text-muted-foreground">
                      {session.providerInstanceId}
                    </p>
                    {!session.supported && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Unavailable. {session.reason}
                      </p>
                    )}
                  </div>
                  <Switch
                    aria-label={`Allow ${session.title} to use ${connection.name}`}
                    checked={connection.grants.includes(sessionKey(session))}
                    disabled={busy || !session.supported}
                    onCheckedChange={(allowed) => {
                      void grant(session, allowed);
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          {phase === "access" ? (
            <>
              <Button
                variant="ghost"
                className="text-destructive"
                disabled={busy}
                onClick={() => {
                  void disconnect();
                }}
              >
                Disconnect
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  void dismiss();
                }}
              >
                Done
              </Button>
            </>
          ) : (
            <>
              {phase === "review" && initial && (
                <Button
                  variant="ghost"
                  className="text-destructive"
                  disabled={busy}
                  onClick={() => {
                    void disconnect();
                  }}
                >
                  Disconnect
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() => {
                  void dismiss();
                }}
              >
                Cancel
              </Button>
              {phase === "review" && (
                <Button form="app-connection-setup" type="submit" disabled={busy}>
                  Continue
                </Button>
              )}
              {phase === "signin" && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    void check();
                  }}
                >
                  {busy && <Spinner />}Check connection
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
