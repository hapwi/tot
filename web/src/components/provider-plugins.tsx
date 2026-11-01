import { EverydayWorkflows } from "@/components/everyday-workflows";
import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
} from "@/components/icons";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { AppIcon } from "@/components/app-icon";
import { PluginDetailDialog, prefetchPluginDetail } from "@/components/plugin-detail-dialog";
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

/** What the provider has installed, then its full catalog; each shows as soon as it arrives. */
type Listing = { installed?: PluginManagerView; catalog?: PluginManagerView; error?: string };
const kindSections: { kind: ExtensionKind; title: string }[] = [
  { kind: "plugin", title: "Apps & plugins" },
  { kind: "mcp", title: "MCP servers" },
  { kind: "skill", title: "Skills" },
];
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
    <span className="flex size-8 items-center justify-center" title="Installed">
      <CheckIcon aria-label="Installed" className="size-4 text-emerald-500" />
    </span>
  );
}

function AppRow({
  app,
  disabled,
  onChoose,
  onOpen,
  onPrefetch,
}: {
  app: CatalogApp;
  disabled: boolean;
  onChoose: (action: ExtensionAction, kind: ExtensionKind, id: string) => void;
  /** Opens the plugin's page, when the provider has one. */
  onOpen?: () => void;
  /** Starts loading the page's details before the click. */
  onPrefetch?: () => void;
}) {
  const { entry } = app;
  const canInstall = entry.state === "available" && entry.actions.includes("install");
  const manage = isAdded(entry) ? entry.actions : [];
  return (
    <li className="flex min-w-0 items-center gap-2 py-1.5">
      <button
        type="button"
        disabled={!onOpen}
        onClick={onOpen}
        onPointerEnter={onPrefetch}
        aria-label={onOpen ? `Open ${app.name}` : undefined}
        className="flex min-w-0 flex-1 items-center gap-3.5 rounded-xl p-1.5 text-left outline-none transition-colors enabled:hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default"
      >
        <AppIcon icon={app.icon} source={app.nativeIcon} name={app.name} className="size-11 rounded-[0.8rem]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={entry.id}>
            {app.name}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[entry.developer, app.description].filter(Boolean).join(" • ")}
          </p>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        {canInstall ? (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            aria-label={`Add ${app.name}`}
            title={`Add ${app.name}`}
            onClick={() => onChoose("install", entry.kind, entry.id)}
          >
            <PlusIcon />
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

  const [states, setStates] = useState<Record<string, Listing>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<Omit<ExtensionRequest, "reviewed"> | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<"installed" | "browse">("installed");
  const [opened, setOpened] = useState<CatalogApp | null>(null);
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
    setFilter({ query: "", category: "all" });
  }, [selectedId]);
  useEffect(() => {
    if (active && selectedId && !states[selectedId]) {
      setStates((current) => ({ ...current, [selectedId]: {} }));
      void loadAll(selectedId);
    }
  }, [active, selectedId, states]);
  useEffect(() => {
    if (review) reviewRef.current?.focus();
  }, [review]);

  async function load(target: string, discover: boolean) {
    const started = machineEpoch();
    try {
      const view = await getJson<PluginManagerView>(
        `/api/provider-plugins?instanceId=${encodeURIComponent(target)}${discover ? "&discover=1" : ""}`,
      );
      if (started === machineEpoch())
        setStates((current) => ({
          ...current,
          [target]: { ...current[target], [discover ? "catalog" : "installed"]: view, error: undefined },
        }));
    } catch (error) {
      if (started === machineEpoch())
        setStates((current) => ({
          ...current,
          [target]: {
            ...current[target],
            error: error instanceof Error ? error.message : "The provider's apps are unavailable.",
          },
        }));
    }
  }
  // Installed first: it is small and shows at once. The catalog follows for Browse.
  async function loadAll(target: string) {
    setRefreshing(true);
    try {
      await load(target, false);
      await load(target, true);
    } finally {
      setRefreshing(false);
    }
  }
  const listing = selectedId ? states[selectedId] : undefined;
  const view = listing?.catalog ?? listing?.installed ?? null;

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
      await loadAll(target);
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

  const installedApps = (view?.entries ?? []).filter(isAdded).map(describeApp);
  // Some catalogs list apps only by an opaque id; with no name there is nothing to choose from.
  const opaque = (app: CatalogApp) => /^app-[0-9a-f]{16,}$/i.test(app.name);
  const fullCatalog = (listing?.catalog?.entries ?? [])
    .filter((entry) => !isAdded(entry))
    .map(describeApp);
  const catalogApps = fullCatalog.filter((app) => !opaque(app));
  const unnamed = fullCatalog.length - catalogApps.length;
  const browsing = tab === "browse";
  const pool = browsing ? catalogApps : installedApps;
  // Apps the provider describes properly (a real name and icon) lead; bare catalog ids follow.
  const described = (app: CatalogApp) => (app.recognized || app.nativeIcon ? 0 : 1);
  const matches = filterApps(pool, browsing ? filter : { ...filter, category: "all" }).toSorted(
    (a, b) =>
      (browsing ? Number(Boolean(b.entry.featured)) - Number(Boolean(a.entry.featured)) || described(a) - described(b) : 0) ||
      a.name.localeCompare(b.name),
  );
  const categoryChips: { value: CatalogFilter["category"]; label: string }[] = [
    { value: "all", label: "All" },
    ...groupApps(catalogApps.filter((app) => app.entry.kind !== "skill")).map(({ category }) => ({
      value: category,
      label: category,
    })),
  ];
  const providerName = selected ? selected.name : "this provider";
  const sections = kindSections
    .map((section) => {
      const rows = matches.filter((app) => app.entry.kind === section.kind);
      return { ...section, total: rows.length, rows: rows.slice(0, RENDER_LIMIT) };
    })
    .filter((section) => section.total > 0);

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <EverydayWorkflows />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-base font-medium">Apps &amp; connections</h3>
          <p className="text-sm text-muted-foreground">
            What {providerName} can use. Tot uses these in its own work on this host.
          </p>
        </div>
        {providers.length > 1 && (
          <RadioGroupPrimitive.Root
            aria-label="Provider"
            value={selectedId ?? ""}
            disabled={pending}
            onValueChange={onInstanceChange}
            className="flex shrink-0 rounded-lg bg-muted p-0.5"
          >
            {providers.map((row) => (
              <RadioGroupPrimitive.Item
                key={row.instanceId}
                value={row.instanceId}
                className="flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-xs"
              >
                <ProviderIcon driverKind={row.driver} className="size-3.5" />
                {row.name}
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>
        )}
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

      {selectedId && (
        <PluginDetailDialog
          instanceId={selectedId}
          pluginId={opened?.entry.id ?? null}
          initial={
            opened
              ? {
                  name: opened.name,
                  description: opened.description,
                  developer: opened.entry.developer ?? null,
                  category: opened.entry.category ?? null,
                  icon: opened.nativeIcon,
                  brandIcon: opened.icon,
                  version: opened.entry.version,
                  installed: isAdded(opened.entry),
                }
              : null
          }
          canInstall={Boolean(local && opened?.entry.actions.includes("install"))}
          onOpenChange={(open) => !open && setOpened(null)}
          onInstall={() => {
            if (!opened) return;
            choose("install", opened.entry.kind, opened.entry.id);
            setOpened(null);
          }}
        />
      )}
      {providers.length > 0 && (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <div role="tablist" aria-label="Apps view" className="flex shrink-0 rounded-lg bg-muted p-0.5">
                {(
                  [
                    // Like the provider's own app, the count is apps and plugins; skills and MCP servers count in their sections.
                    ["installed", "Installed", installedApps.filter((app) => app.entry.kind === "plugin").length],
                    ["browse", "Browse", listing?.catalog ? catalogApps.length : null],
                  ] as const
                ).map(([value, label, count]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={tab === value}
                    onClick={() => setTab(value)}
                    className="flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
                  >
                    {label}
                    {count !== null && <span className="tabular-nums text-muted-foreground">{count}</span>}
                  </button>
                ))}
              </div>
              <div className="relative min-w-0 flex-1">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label={`Search ${browsing ? "the catalog" : "installed apps"} for ${providerName}`}
                  placeholder={browsing ? "Search the catalog" : "Search installed"}
                  value={filter.query}
                  onChange={(event) => setFilter({ ...filter, query: event.target.value })}
                  className="h-8 pl-8 text-sm"
                />
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh apps"
                disabled={refreshing || pending}
                onClick={() => selectedId && void loadAll(selectedId)}
              >
                {refreshing ? <Spinner /> : <RefreshCwIcon />}
              </Button>
            </div>
            {browsing && categoryChips.length > 2 && (
              <div className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1" role="group" aria-label="Categories">
                {categoryChips.map((chip) => (
                  <button
                    key={chip.value}
                    type="button"
                    aria-pressed={filter.category === chip.value}
                    onClick={() => setFilter({ ...filter, category: chip.value })}
                    className={cn(
                      "h-6 shrink-0 rounded-full px-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
                      filter.category === chip.value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(message || pending) && (
            <div aria-live="polite" className="flex flex-col gap-2">
              {pending && (
                <p role="status" className="flex items-center gap-2 text-sm">
                  <Spinner className="size-3" />
                  Applying the change…
                </p>
              )}
              {message && (
                <p role="status" className="text-sm whitespace-pre-wrap">
                  {message}
                </p>
              )}
            </div>
          )}
          {listing?.error && !view && (
            <p role="alert" className="text-sm text-destructive">
              {listing.error}
            </p>
          )}
          {view && !local && (
            <p className="text-xs text-muted-foreground">View only. Make changes from Tot on the host computer.</p>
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

          {!view && !listing?.error && (
            <div className="flex flex-col gap-2" aria-hidden>
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-3 py-2">
                  <span className="size-9 shrink-0 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
                  <span className="h-3 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                </div>
              ))}
            </div>
          )}
          {view && (
            <div className="flex flex-col gap-6" aria-label={browsing ? "Catalog" : "Installed"}>
              {browsing && !listing?.catalog && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="size-3" />
                  Loading {providerName}'s catalog…
                </p>
              )}
              {(!browsing || listing?.catalog) && sections.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {filter.query.trim()
                    ? `Nothing matches “${filter.query.trim()}”.`
                    : browsing
                      ? "Nothing more to add in this category."
                      : `${providerName} has nothing installed yet. Browse to add apps.`}
                </p>
              )}
              {sections.map((section) => (
                <section key={section.kind} className="space-y-1" aria-label={section.title}>
                  <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    {section.title}
                    <span className="tabular-nums">{section.total}</span>
                  </h4>
                  <ul className="grid gap-x-6 @2xl:grid-cols-2">
                    {section.rows.map((app) => (
                      <AppRow
                        key={app.key}
                        app={app}
                        disabled={!local || pending}
                        onChoose={choose}
                        onOpen={view?.driver === "codex" && app.entry.kind === "plugin" ? () => setOpened(app) : undefined}
                        onPrefetch={
                          view?.driver === "codex" && app.entry.kind === "plugin" && selectedId
                            ? () => prefetchPluginDetail(selectedId, app.entry.id)
                            : undefined
                        }
                      />
                    ))}
                  </ul>
                  {section.total > section.rows.length && (
                    <p className="pt-1 text-xs text-muted-foreground">
                      Showing {section.rows.length} of {section.total}. Search to find another.
                    </p>
                  )}
                  {browsing && section.kind === "plugin" && unnamed > 0 && (
                    <p className="pt-1 text-xs text-muted-foreground">
                      Plus {unnamed.toLocaleString()} apps {providerName} lists without names. Add those from{" "}
                      {providerName} itself.
                    </p>
                  )}
                </section>
              ))}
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
