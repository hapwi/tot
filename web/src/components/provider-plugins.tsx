import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  CompassIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { AppIcon } from "@/components/app-icon";
import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getJson, post } from "@/lib/api";
import {
  describeApp,
  filterApps,
  groupApps,
  isAdded,
  type CatalogApp,
  type CatalogFilter,
} from "@/lib/app-catalog";
import { machineEpoch, currentMachine } from "@/lib/machines";
import { providerLabel } from "@/lib/provider-label";
import { refreshProviders, useProviders } from "@/lib/provider-store";
import { cn } from "@/lib/utils";
import type {
  ExtensionAction,
  ExtensionKind,
  ExtensionRequest,
  ExtensionResult,
  PluginManagerView,
} from "../../../src/shared/provider-plugins.ts";

type State =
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
const RENDER_LIMIT = 120;

function RowStatus({ app }: { app: CatalogApp }) {
  const { entry } = app;
  if (entry.kind === "skill")
    return <span className="text-xs text-muted-foreground">Available</span>;
  if (entry.state === "disabled")
    return <span className="text-xs text-muted-foreground">Disabled</span>;
  if (entry.state === "error")
    return <span className="text-xs text-destructive">Needs attention</span>;
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <CheckIcon aria-hidden className="size-3.5 text-emerald-500" />
      Added
    </span>
  );
}

function AppRow({
  app,
  disabled,
  onChoose,
}: {
  app: CatalogApp;
  disabled: boolean;
  onChoose: (action: ExtensionAction, kind: ExtensionKind, id: string) => void;
}) {
  const { entry } = app;
  const canInstall = entry.state === "available" && entry.actions.includes("install");
  const manage = isAdded(entry) ? entry.actions : [];
  return (
    <li className="flex min-w-0 items-center gap-3 rounded-xl px-2 py-2 hover:bg-muted/40">
      <AppIcon icon={app.icon} name={app.name} />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <span className="truncate" title={entry.id}>
            {app.name}
          </span>
          {entry.kind === "mcp" && (
            <span className="shrink-0 rounded bg-muted px-1 text-[0.65rem] leading-4 font-medium text-muted-foreground">
              MCP
            </span>
          )}
        </p>
        <p className="line-clamp-2 text-xs text-muted-foreground">
          {app.description}
          {entry.version ? ` · ${entry.version}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {canInstall ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            aria-label={`Add ${app.name}`}
            onClick={() => onChoose("install", entry.kind, entry.id)}
          >
            Add
          </Button>
        ) : entry.state === "available" ? (
          <span className="text-xs text-muted-foreground">Set up in provider</span>
        ) : (
          <RowStatus app={app} />
        )}
        {manage.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label={`Manage ${app.name}`}
              >
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {manage.map((action) => (
                <DropdownMenuItem
                  key={action}
                  variant={action === "remove" ? "destructive" : undefined}
                  onSelect={() => onChoose(action, entry.kind, entry.id)}
                >
                  {labels[action]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}

/**
 * Apps & connections: the selected provider's native plugin and MCP catalog on this Tot host. Every
 * row is something that provider reported; nothing signs in or installs until the exact native
 * change has been reviewed and confirmed.
 */
export function AppsConnections({
  active,
  instanceId,
  onInstanceChange,
  onOpenProviders,
}: {
  active: boolean;
  instanceId: string | null;
  onInstanceChange: (instanceId: string) => void;
  onOpenProviders: () => void;
}) {
  const { snapshot } = useProviders();
  const local = currentMachine() === null;
  const providers =
    snapshot.phase === "ready"
      ? snapshot.view.providers.filter((row) => row.enabled && row.installed)
      : [];
  const selected = providers.find((row) => row.instanceId === instanceId) ?? providers[0] ?? null;
  const selectedId = selected?.instanceId ?? null;

  const [states, setStates] = useState<Record<string, State>>({});
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<Omit<ExtensionRequest, "reviewed"> | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [message, setMessage] = useState("");
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<"plugin" | "mcp">("plugin");
  const [filter, setFilter] = useState<CatalogFilter>({ query: "", category: "all" });
  const epoch = machineEpoch();
  const reviewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active) void refreshProviders();
  }, [active]);
  useEffect(() => {
    setStates({});
    setReview(null);
    setMessage("");
    setPending(false);
    setId("");
    setUrl("");
  }, [epoch]);
  useEffect(() => {
    setReview(null);
    setMessage("");
    setId("");
    setUrl("");
    setFilter((current) => ({ ...current, category: "all" }));
  }, [selectedId]);
  useEffect(() => {
    if (active && selectedId && !states[selectedId]) {
      setStates((current) => ({ ...current, [selectedId]: { phase: "loading" } }));
      void load(selectedId);
    }
  }, [active, selectedId, states]);
  useEffect(() => {
    if (review) reviewRef.current?.focus();
  }, [review]);

  async function load(target: string, discover = false) {
    const started = machineEpoch();
    setPending(true);
    setMessage("");
    setReview(null);
    try {
      const view = await getJson<PluginManagerView>(
        `/api/provider-plugins?instanceId=${encodeURIComponent(target)}${discover ? "&discover=1" : ""}`,
      );
      if (started === machineEpoch())
        setStates((current) => ({ ...current, [target]: { phase: "ready", view } }));
    } catch (error) {
      if (started === machineEpoch())
        setStates((current) => ({
          ...current,
          [target]: {
            phase: "error",
            message: error instanceof Error ? error.message : "Native listing unavailable.",
          },
        }));
    } finally {
      if (started === machineEpoch()) setPending(false);
    }
  }
  const state = selectedId ? states[selectedId] : undefined;
  const view = state?.phase === "ready" ? state.view : null;

  function choose(action: ExtensionAction, entryKind: ExtensionKind, entryId: string) {
    setTrusted(false);
    setMessage("");
    if (!view) return;
    setReview({
      instanceId: view.instanceId,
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
    const target = review.instanceId;
    setPending(true);
    try {
      const result = await post<ExtensionResult>("/api/provider-plugins/action", {
        ...review,
        reviewed: true,
      });
      if (started !== machineEpoch()) return;
      setMessage(`${result.outcome === "unconfirmed" ? "Unconfirmed. " : ""}${result.message}`);
      setReview(null);
      setStates((current) => {
        const { [target]: _stale, ...rest } = current;
        return result.view ? { ...rest, [target]: { phase: "ready", view: result.view } } : rest;
      });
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

  const canAdd = view?.capabilities.find((c) => c.kind === kind)?.actions.includes("install");
  const manualId =
    kind === "mcp" || (view && ["pi", "opencode", "antigravity"].includes(view.driver));
  const apps = view?.entries.map(describeApp) ?? [];
  const matches = filterApps(apps, filter);
  const shown = matches.slice(0, RENDER_LIMIT);
  const chips: { value: CatalogFilter["category"]; label: string }[] = [
    { value: "all", label: "All" },
    ...(apps.some((app) => isAdded(app.entry))
      ? [{ value: "added" as const, label: "Added" }]
      : []),
    ...groupApps(apps).map(({ category }) => ({ value: category, label: category })),
  ];
  const providerName = selected ? selected.name : "this provider";
  const marketplaceLoaded = apps.some((app) => app.entry.state === "available");

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-medium">Apps &amp; connections</h3>
        <p className="text-sm text-muted-foreground">
          Add plugins and MCP servers to the provider you choose. Changes apply to that provider on
          this Tot host.
        </p>
      </div>

      {snapshot.phase === "ready" && providers.length === 0 && (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-card/40 p-4 text-sm">
          <p>No provider is ready. Install and enable one to manage its apps.</p>
          <Button size="sm" variant="outline" onClick={onOpenProviders}>
            Open Providers
          </Button>
        </div>
      )}
      {snapshot.phase !== "ready" && snapshot.phase !== "loading" && (
        <p role="status" className="text-sm text-muted-foreground">
          Providers are unavailable on this Tot host, so apps cannot be listed.
        </p>
      )}

      {providers.length > 0 && (
        <>
          <RadioGroupPrimitive.Root
            aria-label="Provider"
            value={selectedId ?? ""}
            disabled={pending}
            onValueChange={onInstanceChange}
            className="flex flex-wrap gap-2"
          >
            {providers.map((row) => (
              <RadioGroupPrimitive.Item
                key={row.instanceId}
                value={row.instanceId}
                className="flex h-9 items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-3 text-sm text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:font-medium data-[state=checked]:text-foreground"
              >
                <ProviderIcon driverKind={row.driver} className="size-4" />
                {row.name}
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-full flex-1 @md:min-w-48">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label={`Search apps for ${providerName}`}
                  placeholder="Search apps and skills"
                  value={filter.query}
                  onChange={(event) => setFilter({ ...filter, query: event.target.value })}
                  className="h-10 rounded-full pl-9"
                />
              </div>
              <Button
                size="icon"
                variant="outline"
                aria-label="Refresh apps"
                disabled={pending || !selectedId}
                onClick={() => selectedId && void load(selectedId)}
              >
                {pending ? <Spinner /> : <RefreshCwIcon />}
              </Button>
              {view?.discovery && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8"
                  disabled={pending}
                  onClick={() => selectedId && void load(selectedId, true)}
                >
                  <CompassIcon data-icon="inline-start" />
                  Browse marketplaces
                </Button>
              )}
            </div>
            {chips.length > 2 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
                {chips.map((chip) => (
                  <button
                    key={chip.value}
                    type="button"
                    aria-pressed={filter.category === chip.value}
                    onClick={() => setFilter({ ...filter, category: chip.value })}
                    className={cn(
                      "h-7 rounded-full px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      filter.category === chip.value
                        ? "bg-foreground text-background"
                        : "bg-muted/70 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
            {view?.discovery && !marketplaceLoaded && (
              <p className="text-xs text-muted-foreground">
                Browse marketplaces to list more apps. This may contact the marketplaces configured
                for {providerName}.
              </p>
            )}
          </div>

          <div aria-live="polite" className="flex flex-col gap-2 empty:hidden">
            {pending && (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Spinner className="size-3" />
                {review ? "Applying native change…" : "Reading native provider…"}
              </p>
            )}
            {message && (
              <p role="status" className="text-sm whitespace-pre-wrap">
                {message}
              </p>
            )}
          </div>
          {state?.phase === "error" && (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          )}
          {view && !local && (
            <p className="text-xs">View only. Make changes from Tot on the host computer.</p>
          )}

          {view && review && (
            <div
              ref={reviewRef}
              tabIndex={-1}
              className="flex flex-col gap-3 rounded-xl border border-foreground/20 bg-muted/40 p-4 text-sm outline-none"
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

          {state?.phase === "loading" && !pending && (
            <p className="text-sm text-muted-foreground">Reading native provider…</p>
          )}
          {view && (
            <div className="flex flex-col gap-6" aria-label="Native extensions">
              {apps.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No extensions reported. Browse supported marketplaces or register an MCP endpoint
                  below.
                </p>
              )}
              {apps.length > 0 && matches.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {filter.query.trim()
                    ? `No apps match “${filter.query.trim()}”. Tot lists only what ${providerName} reports${view.discovery ? "; browse marketplaces to look further" : ""}.`
                    : "Nothing in this category yet."}
                </p>
              )}
              {groupApps(shown).map((group) => (
                <section key={group.category} className="flex flex-col gap-1">
                  <h4 className="px-2 text-sm font-medium">{group.category}</h4>
                  <ul className="grid grid-cols-1 gap-x-4 @lg:grid-cols-2">
                    {group.apps.map((app) => (
                      <AppRow
                        key={app.key}
                        app={app}
                        disabled={!local || pending}
                        onChoose={choose}
                      />
                    ))}
                  </ul>
                </section>
              ))}
              {matches.length > RENDER_LIMIT && (
                <p className="text-xs text-muted-foreground">
                  Showing the first {RENDER_LIMIT} of {matches.length} extensions. Search by name to
                  find another.
                </p>
              )}
            </div>
          )}

          {view && (
            <div className="flex flex-col gap-1 border-t border-border/50 pt-3">
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button size="sm" variant="ghost" className="group -ml-2">
                    Add manually
                    <ChevronDownIcon
                      data-icon="inline-end"
                      className="transition-transform group-data-[state=open]:rotate-180"
                    />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-2 pt-2">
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
                        ? "Browse marketplaces, then choose Add on an available native package. Discovery may contact configured marketplaces."
                        : "Use the provider guide for this installation route."}
                    </p>
                  )}
                </CollapsibleContent>
              </Collapsible>
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button size="sm" variant="ghost" className="group -ml-2">
                    About {providerLabel(view.driver)} apps
                    <ChevronDownIcon
                      data-icon="inline-end"
                      className="transition-transform group-data-[state=open]:rotate-180"
                    />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3 pt-2">
                  <p className="break-all text-xs text-muted-foreground">
                    {view.driver} {view.version ?? "version unknown"} · User scope on this Tot host
                    <br />
                    {view.profile}
                  </p>
                  <p className="text-xs text-muted-foreground">{view.notice}</p>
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
                </CollapsibleContent>
              </Collapsible>
            </div>
          )}
        </>
      )}
    </div>
  );
}
