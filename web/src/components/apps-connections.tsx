import { useEffect, useState, type ComponentProps } from "react";
import { AppsConnections as ProviderPlugins } from "@/components/provider-plugins";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getJson, post } from "@/lib/api";
import { machineEpoch } from "@/lib/machines";
import { sessionKey, type AppConnectionsView } from "../../../src/shared/app-connections.ts";

export function AppsConnections(props: ComponentProps<typeof ProviderPlugins>) {
  const [shared, setShared] = useState(false);
  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap gap-1 border-b border-border pb-3"
        role="group"
        aria-label="Connection type"
      >
        <Button size="sm" variant={shared ? "ghost" : "secondary"} onClick={() => setShared(false)}>
          Provider apps
        </Button>
        <Button size="sm" variant={shared ? "secondary" : "ghost"} onClick={() => setShared(true)}>
          Direct connections
        </Button>
      </div>
      {shared ? <SharedConnections active={props.active} /> : <ProviderPlugins {...props} />}
    </div>
  );
}

function SharedConnections({ active }: { active: boolean }) {
  const [view, setView] = useState<AppConnectionsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [signIn, setSignIn] = useState<{ id: string; url: string } | null>(null);
  const epoch = machineEpoch();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setView(null);
    setSignIn(null);
    setError(null);
    getJson<AppConnectionsView>("/api/app-connections", { signal: controller.signal })
      .then(setView)
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Connections could not be loaded. Check this device's access and retry.");
      });
    return () => controller.abort();
  }, [active, epoch]);
  async function action(operation: () => Promise<unknown>) {
    const started = machineEpoch();
    setBusy(true);
    setError(null);
    try {
      await operation();
      if (started !== machineEpoch()) return;
      const next = await getJson<AppConnectionsView>("/api/app-connections");
      if (started === machineEpoch()) setView(next);
    } catch {
      if (started === machineEpoch())
        setError("The connection action failed. Refresh and check its status before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4" aria-label="Tot connections" aria-busy={busy}>
      <p className="text-sm text-muted-foreground">
        Connect a service to Tot itself and choose which conversations can use it. Your provider’s
        existing apps stay under Provider apps.
      </p>
      <Button variant="outline" disabled={busy} onClick={() => void action(async () => {})}>
        Refresh connections
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {view?.sessionError && <p role="alert">{view.sessionError}</p>}
      {!view && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading connections…
        </p>
      )}
      {view && (
        <>
          <details className="rounded-xl border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">
              Connect a custom service
            </summary>
            <form
              className="mt-4 flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void action(() => post("/api/app-connections/create", { name, url }));
              }}
            >
              <label className="flex flex-col gap-2 text-xs text-muted-foreground">
                Service name
                <Input
                  aria-label="Service name"
                  placeholder="Service name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  maxLength={80}
                />
              </label>
              <label className="flex flex-col gap-2 text-xs text-muted-foreground">
                MCP HTTPS address
                <Input
                  aria-label="MCP HTTPS address"
                  placeholder="https://service.example/mcp"
                  type="url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  required
                />
              </label>
              <Button className="self-start" disabled={busy}>
                Add service
              </Button>
            </form>
          </details>
          <div className="flex flex-wrap gap-2">
            {view.presets
              .filter(
                (preset) =>
                  !preset.ownApp && !view.connections.some((row) => row.presetId === preset.id),
              )
              .map((preset) => (
                <Button
                  key={preset.id}
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void action(() => post("/api/app-connections/create", { presetId: preset.id }))
                  }
                >
                  Add {preset.name}
                </Button>
              ))}
          </div>
          {view.connections.map((connection) => (
            <div key={connection.id} className="space-y-4 rounded-xl border border-border p-4">
              <p className="text-sm font-medium">{connection.name}</p>
              <p className="text-sm text-muted-foreground">{connection.detail}</p>
              <div className="flex gap-2">
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() =>
                    void action(async () => {
                      const started = machineEpoch();
                      const result = await post<{ authorizationUrl: string | null }>(
                        "/api/app-connections/connect",
                        { id: connection.id },
                      );
                      if (started === machineEpoch() && result.authorizationUrl) {
                        const target = new URL(result.authorizationUrl);
                        if (target.protocol === "https:" && !target.username && !target.password)
                          setSignIn({ id: connection.id, url: target.href });
                      }
                    })
                  }
                >
                  {connection.status === "disconnected" ? "Connect" : "Reconnect"}
                </Button>
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() =>
                    void action(() =>
                      post("/api/app-connections/disconnect", { id: connection.id }),
                    )
                  }
                >
                  Remove
                </Button>
              </div>
              {signIn?.id === connection.id && (
                <a
                  className="text-sm underline"
                  href={signIn.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Continue service sign-in
                </a>
              )}
              <p className="text-xs text-muted-foreground">
                Choose conversations below. Reconnecting clears these choices; new tools may need a
                new provider session.
              </p>
              {view.sessions.map((session) => {
                const granted = connection.grants.includes(sessionKey(session));
                return (
                  <label key={sessionKey(session)} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={granted}
                      disabled={
                        busy ||
                        (!granted && (!session.supported || connection.status !== "connected"))
                      }
                      onChange={(event) =>
                        void action(() =>
                          post("/api/app-connections/grant", {
                            id: connection.id,
                            environmentId: session.environmentId,
                            threadId: session.threadId,
                            providerInstanceId: session.providerInstanceId,
                            allowed: event.target.checked,
                          }),
                        )
                      }
                    />
                    <span>
                      {session.title}
                      <span className="block text-xs text-muted-foreground">{session.reason}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
