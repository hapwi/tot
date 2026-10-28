import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  SearchIcon,
} from "@/components/icons";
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
      Installed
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
    <li className="flex min-w-0 items-center gap-3 py-3">
      <AppIcon icon={app.icon} source={app.nativeIcon} name={app.name} />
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
            variant="outline"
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
  }, [epoch]);
  useEffect(() => {
    setReview(null);
    setMessage("");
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

  async function load(target: string, discover = true) {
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

      setReview(null);
      setStates((current) => {
        const { [target]: _stale, ...rest } = current;
        return result.view ? { ...rest, [target]: { phase: "ready", view: result.view } } : rest;
      });
      await load(target);
      setMessage(`${result.outcome === "unconfirmed" ? "Unconfirmed. " : ""}${result.message}`);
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

  const apps = view?.entries.map(describeApp) ?? [];
  const matches = filterApps(apps, filter);
  const shown = matches
    .toSorted(
      (a, b) => Number(isAdded(b.entry)) - Number(isAdded(a.entry)) || a.name.localeCompare(b.name),
    )
    .slice(0, RENDER_LIMIT);
  const chips: { value: CatalogFilter["category"]; label: string }[] = [
    { value: "all", label: "All" },
    ...(apps.some((app) => isAdded(app.entry))
      ? [{ value: "added" as const, label: "Installed" }]
      : []),
    ...groupApps(apps).map(({ category }) => ({ value: category, label: category })),
  ];
  const providerName = selected ? selected.name : "this provider";

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-medium">Apps &amp; connections</h3>
        <p className="text-sm text-muted-foreground">
          Browse apps supported by your provider. Install and manage them here on this Tot host.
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
                  className="h-10 pl-9"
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
            </div>
            {chips.length > 1 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
                {chips.map((chip) => (
                  <button
                    key={chip.value}
                    type="button"
                    aria-pressed={filter.category === chip.value}
                    onClick={() => setFilter({ ...filter, category: chip.value })}
                    className={cn(
                      "h-7 rounded-md px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      filter.category === chip.value
                        ? "bg-foreground text-background"
                        : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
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
                  No extensions were reported by this provider. Check its catalog support below or
                  refresh to try again.
                </p>
              )}
              {apps.length > 0 && matches.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {filter.query.trim()
                    ? `No apps match “${filter.query.trim()}”. Tot lists only what ${providerName} reports.`
                    : "Nothing in this category yet."}
                </p>
              )}
              {[
                { title: "Installed", rows: shown.filter((app) => isAdded(app.entry)) },
                { title: "Available", rows: shown.filter((app) => !isAdded(app.entry)) },
              ]
                .filter((group) => group.rows.length > 0)
                .map((group) => (
                  <section key={group.title} className="space-y-2" aria-label={group.title}>
                    <h4 className="text-xs font-medium text-muted-foreground">
                      {group.title} <span className="ml-1 tabular-nums">{group.rows.length}</span>
                    </h4>
                    <ul className="divide-y divide-border/60">
                      {group.rows.map((app) => (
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
