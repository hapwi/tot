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
      <div className="flex gap-2" role="group" aria-label="Connection type">
        <Button variant={shared ? "outline" : "secondary"} onClick={() => setShared(false)}>
          Provider plugins
        </Button>
        <Button variant={shared ? "secondary" : "outline"} onClick={() => setShared(true)}>
          Shared connections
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
    <section className="space-y-4" aria-label="Shared connections" aria-busy={busy}>
      <p className="text-sm text-muted-foreground">
        Connect a service once, then choose the exact Tot, persona or project conversations that may
        use its tools. Provider plugins and their accounts stay in their own provider.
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
      {view && (
        <>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void action(() => post("/api/app-connections/create", { name, url }));
            }}
          >
            <Input
              aria-label="Service name"
              placeholder="Service name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={80}
            />
            <Input
              aria-label="MCP HTTPS address"
              placeholder="https://service.example/mcp"
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              required
            />
            <Button disabled={busy}>Add MCP service</Button>
          </form>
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
            <div key={connection.id} className="space-y-2 rounded-lg border p-3">
              <p className="text-sm font-medium">{connection.name}</p>
              <p className="text-sm text-muted-foreground">
                {connection.detail} {connection.toolCount} tools.
              </p>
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
                Reconnecting clears access grants. After sign-in, refresh this list and choose
                conversations again. New tools may require a new provider session.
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
