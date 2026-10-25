import { useEffect, useState } from "react";
import { ChevronDownIcon, PuzzleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getJson, post } from "@/lib/api";
import { machineEpoch } from "@/lib/machines";
import type {
  ExtensionAction,
  ExtensionKind,
  ExtensionRequest,
  ExtensionResult,
  PluginManagerView,
} from "../../../src/shared/provider-plugins.ts";

type State =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; view: PluginManagerView };
const labels: Record<ExtensionAction, string> = {
  install: "Install",
  remove: "Remove",
  enable: "Enable",
  disable: "Disable",
  update: "Update",
};
const kindLabel = { plugin: "Plugins", mcp: "MCP servers", skill: "Skills" };

export function ProviderPlugins({ instanceId, local }: { instanceId: string; local: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ phase: "idle" });
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<Omit<ExtensionRequest, "reviewed"> | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [message, setMessage] = useState("");
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<"plugin" | "mcp">("plugin");
  const [filter, setFilter] = useState("");
  const epoch = machineEpoch();
  useEffect(() => {
    setOpen(false);
    setState({ phase: "idle" });
    setReview(null);
    setMessage("");
    setPending(false);
    setId("");
    setUrl("");
  }, [instanceId, epoch]);
  async function load(discover = false) {
    const started = machineEpoch();
    setPending(true);
    setMessage("");
    setReview(null);
    try {
      const view = await getJson<PluginManagerView>(
        `/api/provider-plugins?instanceId=${encodeURIComponent(instanceId)}${discover ? "&discover=1" : ""}`,
      );
      if (started === machineEpoch()) setState({ phase: "ready", view });
    } catch (error) {
      if (started === machineEpoch())
        setState({
          phase: "error",
          message: error instanceof Error ? error.message : "Native listing unavailable.",
        });
    } finally {
      if (started === machineEpoch()) setPending(false);
    }
  }
  function choose(action: ExtensionAction, entryKind: ExtensionKind, entryId: string) {
    setTrusted(false);
    setMessage("");
    if (!view) return;
    setReview({
      instanceId,
      profileKey: view.profileKey,
      kind: entryKind,
      action,
      id: entryId,
      scope: "user",
      ...(entryKind === "mcp" && action === "install" ? { url } : {}),
    });
  }
  async function apply() {
    if (!review || !trusted) return;
    const started = machineEpoch();
    setPending(true);
    try {
      const result = await post<ExtensionResult>("/api/provider-plugins/action", {
        ...review,
        reviewed: true,
      });
      if (started !== machineEpoch()) return;
      setMessage(`${result.outcome === "unconfirmed" ? "Unconfirmed. " : ""}${result.message}`);
      setReview(null);
      if (result.view) setState({ phase: "ready", view: result.view });
      else setState({ phase: "idle" });
    } catch (error) {
      if (started === machineEpoch()) {
        setMessage(
          error instanceof Error
            ? error.message
            : "The native action failed. Refresh before retrying.",
        );
        setReview(null);
      }
    } finally {
      if (started === machineEpoch()) setPending(false);
    }
  }
  const view = state.phase === "ready" ? state.view : null;
  const canAdd = view?.capabilities.find((c) => c.kind === kind)?.actions.includes("install");
  const manualId =
    kind === "mcp" || (view && ["pi", "opencode", "antigravity"].includes(view.driver));
  const filtered =
    view?.entries.filter((entry) => entry.id.toLowerCase().includes(filter.toLowerCase())) ?? [];
  return (
    <div className="mt-2 w-full min-w-0">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open && state.phase === "idle") {
            setState({ phase: "loading" });
            void load();
          }
        }}
      >
        <PuzzleIcon data-icon="inline-start" /> Plugins &amp; services
        <ChevronDownIcon data-icon="inline-end" className={open ? "rotate-180" : ""} />
      </Button>
      {open && (
        <div
          className="mt-3 flex min-w-0 flex-col gap-4 rounded-lg border p-4 text-sm"
          aria-label="Provider plugin manager"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">Plugins &amp; external services</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={pending} onClick={() => void load()}>
                Refresh
              </Button>
              {view?.discovery && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void load(true)}
                >
                  Browse marketplaces
                </Button>
              )}
            </div>
          </div>
          {pending && (
            <p role="status" className="flex items-center gap-2">
              <Spinner className="size-3" />
              {review ? "Applying native change…" : "Reading native provider…"}
            </p>
          )}
          {state.phase === "error" && (
            <p role="alert" className="text-destructive">
              {state.message}
            </p>
          )}
          {message && (
            <p role="status" className="whitespace-pre-wrap text-xs">
              {message}
            </p>
          )}
          {view && (
            <>
              <p className="break-all text-xs text-muted-foreground">
                {view.driver} {view.version ?? "version unknown"} · User scope on this Tot host
                <br />
                {view.profile}
              </p>
              <p className="text-xs text-muted-foreground">{view.notice}</p>
              {!local && (
                <p className="text-xs">View only. Make changes from Tot on the host computer.</p>
              )}
              {view.capabilities.map((capability) => (
                <div key={capability.kind} className="text-xs">
                  <p className="font-medium">
                    {kindLabel[capability.kind]} ·{" "}
                    {capability.support === "manage"
                      ? "Native management"
                      : capability.support === "read-only"
                        ? "Read only"
                        : "Manage in provider"}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {capability.detail}{" "}
                    <a
                      href={capability.docs}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      Provider guide
                    </a>
                  </p>
                </div>
              ))}
              <label className="text-xs text-muted-foreground">
                Filter extensions
                <Input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Name"
                />
              </label>
              <div className="max-h-64 overflow-auto" aria-label="Native extensions">
                {view.entries.length === 0 && (
                  <p className="py-2 text-xs text-muted-foreground">
                    No extensions reported. Browse supported marketplaces or register an MCP
                    endpoint below.
                  </p>
                )}
                {filtered.slice(0, 100).map((entry, index) => (
                  <div
                    key={`${entry.kind}-${entry.scope}-${entry.id}-${index}`}
                    className="flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-0"
                  >
                    <div className="min-w-0 text-xs">
                      <p className="break-all font-medium">{entry.id}</p>
                      <p className="text-muted-foreground">
                        {entry.kind} · {entry.scope} · {entry.state}
                        {entry.version ? ` · ${entry.version}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {entry.actions.map((action) => (
                        <Button
                          key={action}
                          size="sm"
                          variant="outline"
                          disabled={!local || pending}
                          onClick={() => choose(action, entry.kind, entry.id)}
                        >
                          {labels[action]}
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {filtered.length > 100 && (
                <p className="text-xs text-muted-foreground">
                  Showing the first 100 of {filtered.length} extensions. Filter by name to find
                  another.
                </p>
              )}
              <div className="flex flex-col gap-2 border-t pt-3">
                <label className="text-xs text-muted-foreground">
                  Add to this user profile
                  <select
                    aria-label="Extension type"
                    className="ml-2 rounded border bg-background p-1 text-foreground"
                    value={kind}
                    disabled={pending}
                    onChange={(e) => {
                      setKind(e.target.value as "plugin" | "mcp");
                      setId("");
                      setReview(null);
                    }}
                  >
                    <option value="plugin">Plugin package</option>
                    <option value="mcp">HTTPS MCP server</option>
                  </select>
                </label>
                {manualId && canAdd ? (
                  <>
                    <label className="text-xs text-muted-foreground">
                      {kind === "mcp" ? "Server name" : "Native package ID"}
                      <Input
                        value={id}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={pending || !local}
                        placeholder={
                          kind === "mcp"
                            ? "service-name"
                            : view.driver === "pi"
                              ? "npm:package-name@1.0.0"
                              : view.driver === "antigravity"
                                ? "name@antigravity-plugins-official"
                                : "package-name@1.0.0"
                        }
                        onChange={(e) => setId(e.target.value)}
                      />
                    </label>
                    {kind === "mcp" && (
                      <label className="text-xs text-muted-foreground">
                        Official HTTPS MCP endpoint
                        <Input
                          value={url}
                          autoComplete="off"
                          spellCheck={false}
                          type="url"
                          disabled={pending || !local}
                          placeholder="https://service.example/mcp"
                          onChange={(e) => setUrl(e.target.value)}
                        />
                        <span>
                          No tokens, passwords, query parameters or headers. Configure
                          authentication privately in the provider.
                        </span>
                      </label>
                    )}
                    <div>
                      <Button
                        size="sm"
                        disabled={
                          !local || pending || !id.trim() || (kind === "mcp" && !url.trim())
                        }
                        onClick={() => choose("install", kind, id.trim())}
                      >
                        {kind === "mcp" ? "Review registration" : "Review package"}
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {canAdd
                      ? "Browse marketplaces, then choose Install on an available native package. Discovery may contact configured marketplaces."
                      : "Use the provider guide for this installation route."}
                  </p>
                )}
              </div>
              {review && (
                <div
                  className="flex flex-col gap-3 rounded-md border border-foreground/20 bg-muted/40 p-3"
                  role="region"
                  aria-label="Review extension change"
                >
                  <p className="break-all font-medium">
                    {labels[review.action]} {review.id}
                  </p>
                  <p className="break-all text-xs">
                    User scope · {view.profile}
                    {review.url && (
                      <>
                        <br />
                        {review.url}
                      </>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {review.kind === "mcp"
                      ? "Registering lets the provider contact this endpoint and discover its tools when it next connects. Service access and permissions depend on your separate native authorization. Tot does not sign in or test the service."
                      : "Plugin packages are untrusted code and instructions. They can include hooks, tools and dependencies running as your host account. Native listings do not enumerate all permissions. Review the package source and its provider guide before continuing. Native policy and capability approval still apply."}{" "}
                    {review.action === "remove" &&
                      "Removal changes the native profile and cached installation. Saved data is preserved where the native command supports it."}
                  </p>
                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={trusted}
                      disabled={pending}
                      onChange={(e) => setTrusted(e.target.checked)}
                    />
                    I reviewed this exact native action, its source, user scope and permissions.
                  </label>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={!trusted || pending || !local}
                      onClick={() => void apply()}
                    >
                      {pending && <Spinner data-icon="inline-start" />}Apply native change
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setReview(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
