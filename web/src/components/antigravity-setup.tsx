import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { getJson, post } from "@/lib/api";
import { refreshProviders } from "@/lib/provider-store";
import type { ChatMethods } from "../../../src/shared/chat-contracts.ts";
import type { ProviderRow } from "../../../src/shared/provider-maintenance.ts";

type Install = ChatMethods["provider.install.start"]["output"];
type Auth = ChatMethods["provider.auth.start"]["output"];
type Setup = Install | Auth;
type Action = "install" | "sign-in" | "complete" | "cancel";
const route = "/api/providers/antigravity";
const activePhase = /^(downloading|extracting|verifying|starting|waiting)$/;

function isAuth(state: Setup): state is Auth {
  return Object.hasOwn(state, "flowId");
}

function googleSignIn(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.origin === "https://accounts.google.com" ? url.href : null;
  } catch {
    return null;
  }
}

export function AntigravitySetup({ row, local }: { row: ProviderRow; local: boolean }) {
  const [state, setState] = useState<Setup | null>(null);
  const [installedHere, setInstalledHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [callbackUrl, setCallbackUrl] = useState("");
  const version = useRef(0);
  const auth = state && isAuth(state) ? state : null;
  const installed = row.installed || installedHere;
  const active = Boolean(state && activePhase.test(state.phase));
  const mode = installed ? "sign-in" : "install";
  const instanceId = row.instanceId;
  const authenticated = row.auth === "authenticated";

  const accept = useCallback((next: Setup) => {
    setState(next);
    if (next.phase === "succeeded") {
      if ("operationId" in next) setInstalledHere(true);
      void refreshProviders();
    }
  }, []);
  useEffect(() => {
    if (!local || authenticated || busy) return;
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout>;
    async function load() {
      const current = version.current;
      try {
        const next = await getJson<Setup>(
          `${route}?${new URLSearchParams({ instanceId, action: mode })}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted || current !== version.current) return;
        accept(next);
        if (activePhase.test(next.phase)) poll = setTimeout(load, 1500);
      } catch (cause) {
        if (!controller.signal.aborted && current === version.current)
          setError(cause instanceof Error ? cause.message : "Could not check Antigravity setup.");
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(poll);
    };
  }, [accept, busy, instanceId, local, mode, authenticated]);

  async function act(action: Action, extra?: { flowId: string; callbackUrl?: string }) {
    version.current++;
    setBusy(true);
    setError("");
    try {
      accept(await post<Setup>(route, { instanceId, action, ...extra }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Antigravity setup could not finish.");
    } finally {
      setBusy(false);
    }
  }
  function complete(event: FormEvent) {
    event.preventDefault();
    if (!auth?.flowId || !callbackUrl.trim()) return;
    const value = callbackUrl.trim();
    setCallbackUrl("");
    void act("complete", { flowId: auth.flowId, callbackUrl: value });
  }
  if (authenticated || auth?.phase === "succeeded") return null;
  if (!local)
    return (
      <p className="px-4 pb-3 text-xs text-muted-foreground">
        Open Tot on the host to set up Antigravity.
      </p>
    );
  const link = googleSignIn(auth?.authorizationUrl);
  return (
    <div className="flex flex-col items-start gap-2 px-4 pb-3 text-xs text-muted-foreground">
      <p>Tot uses its own Antigravity runtime and Google sign-in.</p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {state?.message && state.phase !== "idle" && <p role="status">{state.message}</p>}
      {!active && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void act(installed ? "sign-in" : "install")}
        >
          {installed ? "Sign in to Antigravity" : "Install Antigravity"}
        </Button>
      )}
      {auth?.phase === "waiting" && link && (
        <form className="flex w-full flex-wrap items-end gap-2" onSubmit={complete}>
          <Button asChild size="sm" variant="outline">
            <a href={link} target="_blank" rel="noreferrer">
              Open Google sign-in
            </a>
          </Button>
          <label className="flex min-w-48 flex-1 flex-col gap-1">
            Return URL from Antigravity
            <input
              className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={callbackUrl}
              onChange={(event) => setCallbackUrl(event.target.value)}
            />
          </label>
          <Button size="sm" disabled={busy || !callbackUrl.trim()}>
            Finish sign-in
          </Button>
        </form>
      )}
      {active && auth?.flowId && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => auth.flowId && void act("cancel", { flowId: auth.flowId })}
        >
          Cancel sign-in
        </Button>
      )}
    </div>
  );
}
