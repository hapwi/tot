import { prefetchPluginDetail } from "@/lib/plugin-details";
import { EverydayWorkflows } from "@/components/everyday-workflows";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import { AppIcon } from "@/components/app-icon";
import { PluginDetailDialog } from "@/components/plugin-detail-dialog";
import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getJson, post } from "@/lib/api";
import {
  describeApp,
  filterApps,
  groupApps,
  isAdded,
  reconcileCatalog,
  type CatalogApp,
  type CatalogFilter,
} from "@/lib/app-catalog";
import { machineEpoch, currentMachine } from "@/lib/machines";
import { providerLabel } from "@/lib/provider-label";
import { refreshProviders, useProviders } from "@/lib/provider-store";
import { clearPluginDetails } from "@/lib/plugin-details";
import { cn } from "@/lib/utils";
import type {
  ExtensionAction,
  ExtensionKind,
  ExtensionRequest,
  ExtensionResult,
  PluginManagerView,
  PluginSessionRefresh,
} from "../../../src/shared/provider-plugins.ts";

/** What the provider has installed, then its full catalog; each shows as soon as it arrives. */
type Listing = { installed?: PluginManagerView; catalog?: PluginManagerView; error?: string };
const kindSections: { kind: ExtensionKind; title: string }[] = [
  { kind: "app", title: "Connected apps" },
  { kind: "plugin", title: "Plugins" },
  { kind: "mcp", title: "MCP servers" },
  { kind: "skill", title: "Skills" },
];
const labels: Record<ExtensionAction, string> = {
  install: "Add",
  remove: "Remove",
  enable: "Enable",
  disable: "Disable",
  update: "Update",
};
const kindLabel = { app: "Connected apps", plugin: "Plugins", mcp: "MCP servers", skill: "Skills" };
const RENDER_LIMIT = 120;
const progressLabels: Record<ExtensionAction, string> = {
  install: "Adding",
  remove: "Removing",
  enable: "Enabling",
  disable: "Disabling",
  update: "Updating",
};
type PendingAction = { request: ExtensionRequest; name: string };
type ActionMessage = { text: string; error: boolean };

function RowStatus({ app, providerName }: { app: CatalogApp; providerName: string }) {
  const { entry } = app;
  if (entry.kind === "app")
    return (
      <span
        className="text-xs text-muted-foreground"
        title={
          entry.runtimeCallable
            ? `${providerName} reports this app’s tools as enabled. Account access is checked when used.`
            : undefined
        }
      >
        {entry.state === "disabled"
          ? "Disabled"
          : entry.runtimeCallable
            ? "Enabled"
            : "Unavailable"}
      </span>
    );
  if (entry.kind === "skill")
    return <span className="text-xs text-muted-foreground">Available</span>;
  if (entry.state === "disabled")
    return <span className="text-xs text-muted-foreground">Disabled</span>;
  if (entry.state === "error")
    return <span className="text-xs text-destructive">Needs attention</span>;
  if (entry.setupRequired)
    return <span className="text-xs text-muted-foreground">Setup required</span>;
  if (entry.state === "configured")
    return <span className="text-xs text-muted-foreground">Configured</span>;
  return (
    <span className="flex size-8 items-center justify-center" title="Installed">
      <CheckIcon aria-label="Installed" className="size-4 text-(--tot-settled)" />
    </span>
  );
}

function AppRow({
  app,
  disabled,
  providerName,
  pending,
  onChoose,
  onOpen,
  onPrefetch,
}: {
  app: CatalogApp;
  disabled: boolean;
  providerName: string;
  pending: ExtensionAction | null;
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
    <li className="flex min-w-0 items-center gap-2 py-1.5" aria-busy={Boolean(pending)}>
      <button
        type="button"
        disabled={!onOpen}
        onClick={onOpen}
        onPointerEnter={onPrefetch}
        aria-label={onOpen ? `Open ${app.name}` : undefined}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors enabled:hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default"
      >
        <AppIcon
          icon={app.icon}
          source={app.nativeIcon}
          name={app.name}
          className="size-10 rounded-lg"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{app.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {[entry.developer, app.description].filter(Boolean).join(" • ")}
          </p>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        {pending ? (
          <span
            role="status"
            className="flex items-center gap-1.5 px-2 text-xs text-muted-foreground"
          >
            <Spinner className="size-3.5" /> {progressLabels[pending]}…
          </span>
        ) : canInstall ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            aria-label={`Add ${app.name}`}
            title={`Add ${app.name}`}
            onClick={() => onChoose("install", entry.kind, entry.id)}
          >
            <PlusIcon data-icon="inline-start" /> Add
          </Button>
        ) : entry.state === "available" ? (
          <span className="text-xs text-muted-foreground">Set up in provider</span>
        ) : (
          <RowStatus app={app} providerName={providerName} />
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
 * row is something that provider reported. Explicit actions run directly; the provider retains
 * its own sign-in, trust and tool permission requirements.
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
  return (
    <AppsConnectionsContent
      {...useAppsConnectionsController({ active, instanceId, onInstanceChange, onOpenProviders })}
    />
  );
}

function useAppsConnectionsController({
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
  const providers = snapshot.phase === "ready" ? snapshot.view.providers : [];
  const selected = providers.find((row) => row.instanceId === instanceId) ?? providers[0] ?? null;
  const selectedId = selected?.instanceId ?? null;

  const [states, setStates] = useState<Record<string, Listing>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const actionLock = useRef(false);
  const [message, setMessage] = useState<ActionMessage | null>(null);
  const [sessionRefresh, setSessionRefresh] = useState<{
    instanceId: string;
    pending: boolean;
    result?: PluginSessionRefresh;
  } | null>(null);
  const sessionRefreshLock = useRef(false);
  const [tab, setTab] = useState<"installed" | "browse">("browse");
  const [opened, setOpened] = useState<CatalogApp | null>(null);
  const [filter, setFilter] = useState<CatalogFilter>({ query: "", category: "all" });
  const epoch = machineEpoch();

  useEffect(() => {
    if (active) void refreshProviders();
  }, [active]);
  useEffect(() => {
    setStates({});
    setOpened(null);
    setMessage(null);
    setPending(null);
    setRefreshing(false);
    setSessionRefresh(null);
    sessionRefreshLock.current = false;
    actionLock.current = false;
  }, [epoch]);
  const [shownProvider, setShownProvider] = useState(selectedId);
  if (shownProvider !== selectedId) {
    setShownProvider(selectedId);
    setOpened(null);
    setMessage(null);
    setFilter({ query: "", category: "all" });
  }
  const loadFromEffect = useEffectEvent((target: string) => loadAll(target));
  useEffect(() => {
    if (!active || !selectedId || refreshing) return;
    const listing = states[selectedId];
    if (!listing || (tab === "browse" && !listing.catalog && !listing.error))
      void loadFromEffect(selectedId);
  }, [active, tab, selectedId, states, refreshing]);

  async function load(target: string, discover: boolean, refresh = false) {
    const started = machineEpoch();
    try {
      const view = await getJson<PluginManagerView>(
        `/api/provider-plugins?instanceId=${encodeURIComponent(target)}${discover ? "&discover=1" : ""}${refresh ? "&refresh=1" : ""}`,
        { signal: AbortSignal.timeout(60_000) },
      );
      if (started === machineEpoch())
        setStates((current) => ({
          ...current,
          [target]: { ...current[target], [discover ? "catalog" : "installed"]: view },
        }));
    } catch (error) {
      if (started === machineEpoch())
        setStates((current) => ({
          ...current,
          [target]: {
            ...current[target],
            error:
              error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)
                ? "The provider's list timed out. Refresh to retry, or complete setup in the provider. Installed packages do not confirm access."
                : error instanceof Error
                  ? error.message
                  : "The provider's apps are unavailable.",
          },
        }));
    }
  }
  // Independent native listings render as soon as each arrives.
  async function loadAll(target: string, refresh = false) {
    const started = machineEpoch();
    setRefreshing(true);
    setStates((current) => ({ ...current, [target]: { ...current[target], error: undefined } }));
    try {
      await Promise.all([
        ...(refresh || !states[target]?.installed ? [load(target, false, refresh)] : []),
        ...(tab === "browse" ? [load(target, true, refresh)] : []),
      ]);
    } finally {
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (started === machineEpoch()) setRefreshing(false);
    }
  }
  const listing = selectedId ? states[selectedId] : undefined;
  const view = deriveAppsConnectionsControllerView(tab, listing);

  function choose(action: ExtensionAction, entryKind: ExtensionKind, entryId: string) {
    if (!view || !local || actionLock.current) return;
    const entry = view.entries.find(
      (item) =>
        item.kind === entryKind &&
        item.id === entryId &&
        item.scope === "user" &&
        item.actions.includes(action),
    );
    if (!entry) return;
    const request: ExtensionRequest = {
      instanceId: view.instanceId,
      profileKey: view.profileKey,
      kind: entryKind,
      action,
      id: entryId,
      scope: "user",
    };
    actionLock.current = true;
    if (action === "install" && entryKind === "plugin") setOpened(describeApp(entry, 0));
    setMessage(null);
    setPending({ request, name: describeApp(entry, 0).name });
    void apply(request);
  }
  async function apply(request: ExtensionRequest) {
    const started = machineEpoch();
    const target = request.instanceId;
    try {
      const result = await post<ExtensionResult>(
        "/api/provider-plugins/action",
        request,
        AbortSignal.timeout(120_000),
      );
      if (started !== machineEpoch()) return;
      clearPluginDetails();
      // Use the provider's observed state immediately, even if catalog refresh fails.
      if (result.view) {
        const installed = result.view;
        setStates((current) => {
          const previous = current[target];
          const catalog = previous?.catalog;
          return {
            ...current,
            [target]: {
              ...previous,
              installed,
              catalog: catalog
                ? { ...catalog, entries: reconcileCatalog(catalog.entries, installed.entries) }
                : undefined,
            },
          };
        });
      }
      setMessage({ text: result.message, error: result.outcome === "unconfirmed" });
      if (result.outcome === "confirmed") void refreshTools(target, request.profileKey);
      void loadAll(target, true);
    } catch (error) {
      if (started === machineEpoch()) {
        setMessage({
          text:
            error instanceof Error
              ? ["AbortError", "TimeoutError"].includes(error.name)
                ? "The provider has not confirmed this action in time. It may still finish. Refresh its installed state before retrying; complete setup in the provider."
                : error.message
              : "Could not complete this action. Refresh before retrying.",
          error: true,
        });
      }
    } finally {
      if (started === machineEpoch()) {
        actionLock.current = false;
        setPending(null);
      }
    }
  }
  async function refreshTools(target: string, profileKey: string) {
    if (!local || sessionRefreshLock.current) return;
    const started = machineEpoch();
    sessionRefreshLock.current = true;
    setSessionRefresh({ instanceId: target, pending: true });
    try {
      const result = await post<PluginSessionRefresh>(
        "/api/provider-plugins/refresh-session",
        { instanceId: target, profileKey },
        AbortSignal.timeout(30_000),
      );
      if (started === machineEpoch())
        setSessionRefresh({ instanceId: target, pending: false, result });
    } catch {
      if (started === machineEpoch())
        setSessionRefresh({
          instanceId: target,
          pending: false,
          result: {
            status: "unavailable",
            message:
              "The provider did not confirm a live tool refresh. Retry after its current work finishes. Access is not verified.",
          },
        });
    } finally {
      if (started === machineEpoch()) sessionRefreshLock.current = false;
    }
  }

  const installedApps = useMemo(
    () => (listing?.installed?.entries ?? view?.entries ?? []).filter(isAdded).map(describeApp),
    [listing?.installed, view],
  );
  // Some catalogs list apps only by an opaque id; with no name there is nothing to choose from.
  const opaque = (app: CatalogApp) => app.unnamed;
  const fullCatalog = useMemo(
    () => (listing?.catalog?.entries ?? []).map(describeApp),
    [listing?.catalog],
  );
  const catalogApps = (listing?.catalog ? fullCatalog : installedApps).filter(
    (app) => !opaque(app),
  );
  const unnamed = listing?.catalog ? fullCatalog.length - catalogApps.length : 0;
  const browsing = tab === "browse";
  const pool = browsing ? catalogApps : installedApps;
  // Apps the provider describes properly (a real name and icon) lead; bare catalog ids follow.
  const described = (app: CatalogApp) => (app.recognized || app.nativeIcon ? 0 : 1);
  const matches = filterApps(pool, browsing ? filter : { ...filter, category: "all" }).toSorted(
    (a, b) =>
      (browsing
        ? Number(Boolean(b.entry.featured)) - Number(Boolean(a.entry.featured)) ||
          described(a) - described(b)
        : 0) || a.name.localeCompare(b.name),
  );
  const categoryChips: { value: CatalogFilter["category"]; label: string }[] = [
    { value: "all", label: "All" },
    ...groupApps(catalogApps.filter((app) => app.entry.kind !== "skill")).map(({ category }) => ({
      value: category,
      label: category,
    })),
  ];
  const providerName = selected ? selected.name : "this provider";
  const sections = browsing
    ? groupApps(matches).map(({ category, apps }) => ({
        key: category,
        title: category,
        total: apps.length,
        rows: apps.slice(0, RENDER_LIMIT),
      }))
    : kindSections
        .map((section) => {
          const rows = matches.filter((app) => app.entry.kind === section.kind);
          return {
            key: section.kind,
            title: section.title,
            total: rows.length,
            rows: rows.slice(0, RENDER_LIMIT),
          };
        })
        .filter((section) => section.total > 0);

  return {
    browsing,
    categoryChips,
    choose,
    epoch,
    filter,
    installedApps,
    listing,
    loadAll,
    local,
    message,
    onInstanceChange,
    onOpenProviders,
    opened,
    pending,
    providerName,
    providers,
    refreshTools,
    refreshing,
    sections,
    selected,
    selectedId,
    sessionRefresh,
    setFilter,
    setMessage,
    setOpened,
    setTab,
    snapshot,
    tab,
    unnamed,
    view,
  };
}

function AppsConnectionsContent(viewState: ReturnType<typeof useAppsConnectionsController>) {
  const {
    listing,
    loadAll,
    local,
    message,
    onInstanceChange,
    onOpenProviders,
    pending,
    providerName,
    providers,
    refreshing,
    selected,
    selectedId,
    snapshot,
    view,
  } = viewState;

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <AppsConnectionsContentDetails
        sectionState={{ providerName, providers, selectedId, pending, onInstanceChange }}
      />

      {snapshot.phase === "loading" && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading providers…
        </p>
      )}
      {selected && (!selected.installed || !selected.enabled) && (
        <Alert>
          <AlertTitle>
            {selected.name} is {!selected.installed ? "not installed" : "disabled"}
          </AlertTitle>
          <AlertDescription>
            Set up this provider to manage its supported apps and plugins.
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={onOpenProviders}>
              Open Providers
            </Button>
          </AlertAction>
        </Alert>
      )}
      {snapshot.phase === "ready" && snapshot.view.refreshError && (
        <p role="alert" className="text-sm text-destructive">
          {snapshot.view.refreshError}
        </p>
      )}
      {snapshot.phase === "ready" && snapshot.view.refreshing && (
        <p role="status" className="text-xs text-muted-foreground">
          Checking provider status…
        </p>
      )}
      {snapshot.phase === "ready" && providers.length === 0 && (
        <div className="tot-card flex flex-col items-start gap-3 p-4 text-sm">
          <p>No provider is ready. Install and enable one to manage its apps.</p>
          <Button size="sm" variant="outline" onClick={onOpenProviders}>
            Open Providers
          </Button>
        </div>
      )}
      {<AppsConnectionsContentDetails3 sectionState={{ snapshot }} />}

      {selectedId && <ConnectionDetail viewState={viewState} />}
      {providers.length > 0 && (
        <AppsConnectionsContentFragment
          sectionState={{
            viewState,
            message,
            pending,
            listing,
            refreshing,
            selectedId,
            loadAll,
            view,
            local,
          }}
        />
      )}
      <EverydayWorkflows />
    </div>
  );
}

function ConnectionFilters({
  viewState,
}: {
  viewState: ReturnType<typeof useAppsConnectionsController>;
}) {
  const {
    browsing,
    categoryChips,
    filter,
    installedApps,
    listing,
    loadAll,
    pending,
    providerName,
    refreshing,
    selectedId,
    setFilter,
    setTab,
    tab,
  } = viewState;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Apps view"
          className="flex shrink-0 rounded-lg bg-(--tot-well-surface) shadow-(--tot-well) p-0.5"
        >
          {(
            [
              ["browse", "Browse", null],
              ["installed", "Installed", listing?.installed ? installedApps.length : null],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className="flex h-8 items-center gap-2 rounded-md px-3 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-(--tot-floating-surface) aria-selected:text-foreground aria-selected:shadow-(--tot-raise)"
            >
              {label}
              {count !== null && (
                <span className="tabular-nums text-muted-foreground">{count}</span>
              )}
            </button>
          ))}
        </div>
        <div className="relative min-w-40 flex-1">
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
          disabled={refreshing || Boolean(pending)}
          onClick={() => selectedId && void loadAll(selectedId, true)}
        >
          {refreshing ? <Spinner /> : <RefreshCwIcon />}
        </Button>
      </div>
      {browsing && categoryChips.length > 2 && (
        <div
          className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1"
          role="group"
          aria-label="Categories"
        >
          {categoryChips.map((chip) => (
            <button
              key={chip.value}
              type="button"
              aria-pressed={filter.category === chip.value}
              onClick={() => setFilter({ ...filter, category: chip.value })}
              className={cn(
                "h-8 shrink-0 rounded-lg px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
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
  );
}

function ConnectionCatalog({
  viewState,
}: {
  viewState: ReturnType<typeof useAppsConnectionsController>;
}) {
  const {
    browsing,
    choose,
    filter,
    installedApps,
    listing,
    local,
    pending,
    providerName,
    sections,
    selectedId,
    setMessage,
    setOpened,
    unnamed,
  } = viewState;

  return (
    <div className="flex flex-col gap-6" aria-label={browsing ? "Catalog" : "Installed"}>
      {browsing && !listing?.catalog && !listing?.error && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-3" />
          Loading {providerName}'s catalog…
          {installedApps.length > 0 ? " Your installed apps are available below." : ""}
        </p>
      )}
      {(!browsing || listing?.catalog) && sections.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {filter.query.trim()
            ? `Nothing matches “${filter.query.trim()}”.`
            : browsing
              ? "No apps in this category."
              : `${providerName} has nothing installed yet. Browse to add apps.`}
        </p>
      )}
      {browsing && unnamed > 0 && (
        <p className="text-xs text-muted-foreground">
          {unnamed.toLocaleString()} {unnamed === 1 ? "app is" : "apps are"} missing a name. Refresh
          to try again.
        </p>
      )}
      {sections.map((section) => (
        <section key={section.key} className="space-y-2" aria-label={section.title}>
          <h4 className="flex items-center gap-2 text-sm font-medium">
            {section.title}
            <span className="tabular-nums">{section.total}</span>
          </h4>
          <ul className="grid gap-x-6 @2xl:grid-cols-2">
            {section.rows.map((app) => (
              <AppRow
                key={app.key}
                app={app}
                providerName={providerName}
                disabled={!local || Boolean(pending)}
                pending={
                  pending &&
                  pending.request.id === app.entry.id &&
                  pending.request.kind === app.entry.kind
                    ? pending.request.action
                    : null
                }
                onChoose={choose}
                onOpen={
                  app.entry.kind === "plugin"
                    ? () => {
                        setOpened(app);
                        setMessage(null);
                      }
                    : undefined
                }
                onPrefetch={
                  app.entry.kind === "plugin" && selectedId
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
        </section>
      ))}
    </div>
  );
}

function ConnectionDetail({
  viewState,
}: {
  viewState: ReturnType<typeof useAppsConnectionsController>;
}) {
  const {
    choose,
    epoch,
    installedApps,
    local,
    message,
    opened,
    pending,
    refreshTools,
    selectedId,
    sessionRefresh,
    setOpened,
    view,
  } = viewState;

  return (
    <PluginDetailDialog
      key={`${epoch}:${selectedId}:${opened?.entry.id ?? ""}`}
      instanceId={selectedId}
      pluginId={opened?.entry.id ?? null}
      initial={connectionPluginPreview(opened, installedApps)}
      canInstall={Boolean(local && !pending && opened?.entry.actions.includes("install"))}
      pending={
        pending &&
        pending.request.id === opened?.entry.id &&
        pending.request.kind === opened?.entry.kind
          ? pending.request.action
          : null
      }
      message={message}
      refreshPending={sessionRefresh?.instanceId === selectedId && sessionRefresh.pending}
      refreshResult={sessionRefresh?.instanceId === selectedId ? sessionRefresh.result : undefined}
      onRefreshSession={
        local && view && !pending
          ? () => void refreshTools(view.instanceId, view.profileKey)
          : undefined
      }
      onOpenChange={(open) => !open && setOpened(null)}
      onInstall={() => {
        if (!opened) return;
        choose("install", opened.entry.kind, opened.entry.id);
      }}
      onTryPrompt={(prompt) => {
        setOpened(null);
        window.dispatchEvent(new CustomEvent("tot-compose", { detail: prompt }));
      }}
    />
  );
}

function deriveAppsConnectionsControllerView(
  tab: "installed" | "browse",
  listing: Listing | undefined,
): PluginManagerView | null {
  return tab === "browse"
    ? (listing?.catalog ?? listing?.installed ?? null)
    : (listing?.installed ?? listing?.catalog ?? null);
}

function AppsConnectionsContentDetails({
  sectionState,
}: {
  sectionState: {
    providerName: Parameters<typeof AppsConnectionsContent>[0]["providerName"];
    providers: Parameters<typeof AppsConnectionsContent>[0]["providers"];
    selectedId: Parameters<typeof AppsConnectionsContent>[0]["selectedId"];
    pending: Parameters<typeof AppsConnectionsContent>[0]["pending"];
    onInstanceChange: Parameters<typeof AppsConnectionsContent>[0]["onInstanceChange"];
  };
}) {
  const { providerName, providers, selectedId, pending, onInstanceChange } = sectionState;
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-ui leading-relaxed text-pretty text-muted-foreground">
          Use apps already available to {providerName}, or add something new.
        </p>
      </div>
      {providers.length > 1 && (
        <Select
          value={selectedId ?? ""}
          disabled={Boolean(pending)}
          onValueChange={onInstanceChange}
        >
          <SelectTrigger aria-label="Provider" className="w-full sm:w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {providers.map((row) => (
                <SelectItem key={row.instanceId} value={row.instanceId}>
                  <ProviderIcon driverKind={row.driver} className="size-3.5" />
                  {row.name}
                  {(!row.installed || !row.enabled) && (
                    <span className="text-xs text-muted-foreground">
                      {!row.installed ? "Not installed" : "Disabled"}
                    </span>
                  )}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

function AppsConnectionsContentDetails2({
  sectionState,
}: {
  sectionState: {
    pending: Parameters<typeof AppsConnectionsContentFragment>[0]["sectionState"]["pending"];
    message: Parameters<typeof AppsConnectionsContentFragment>[0]["sectionState"]["message"];
  };
}) {
  const { pending, message } = sectionState;
  return (
    <div aria-live="polite" className="flex flex-col gap-2">
      {pending && (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Spinner className="size-3" />
          {progressLabels[pending.request.action]} {pending.name}…
        </p>
      )}
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={cn("text-sm whitespace-pre-wrap", message.error && "text-destructive")}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}

function connectionPluginPreview(
  opened: ReturnType<typeof useAppsConnectionsController>["opened"],
  installedApps: ReturnType<typeof useAppsConnectionsController>["installedApps"],
) {
  return opened
    ? {
        name: opened.name,
        description: opened.description,
        developer: opened.entry.developer ?? null,
        category: opened.entry.category ?? null,
        icon: opened.nativeIcon,
        brandIcon: opened.icon,
        version: opened.entry.version,
        installed: installedApps.some(
          (app) => app.entry.kind === opened.entry.kind && app.entry.id === opened.entry.id,
        ),
      }
    : null;
}

function AppsConnectionsContentFragment({
  sectionState,
}: {
  sectionState: {
    viewState: Parameters<typeof AppsConnectionsContent>[0];
    message: Parameters<typeof AppsConnectionsContent>[0]["message"];
    pending: Parameters<typeof AppsConnectionsContent>[0]["pending"];
    listing: Parameters<typeof AppsConnectionsContent>[0]["listing"];
    refreshing: Parameters<typeof AppsConnectionsContent>[0]["refreshing"];
    selectedId: Parameters<typeof AppsConnectionsContent>[0]["selectedId"];
    loadAll: Parameters<typeof AppsConnectionsContent>[0]["loadAll"];
    view: Parameters<typeof AppsConnectionsContent>[0]["view"];
    local: Parameters<typeof AppsConnectionsContent>[0]["local"];
  };
}) {
  const { viewState, message, pending, listing, refreshing, selectedId, loadAll, view, local } =
    sectionState;
  return (
    <>
      <ConnectionFilters viewState={viewState} />

      {(message || pending) && (
        <AppsConnectionsContentDetails2 sectionState={{ pending, message }} />
      )}
      {listing?.error && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Apps could not be listed</AlertTitle>
          <AlertDescription>{listing.error}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={refreshing}
              onClick={() => selectedId && void loadAll(selectedId, true)}
            >
              Retry
            </Button>
          </AlertAction>
        </Alert>
      )}
      {view?.warnings?.length ? (
        <div role="alert" className="space-y-2 text-sm text-destructive">
          {view.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => selectedId && void loadAll(selectedId, true)}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {view && !local && (
        <p className="text-xs text-muted-foreground">
          View only. Make changes from Tot on the host computer.
        </p>
      )}

      {!view && !listing?.error && (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading apps">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-3 py-2">
              <span className="size-9 shrink-0 rounded-lg bg-muted " />
              <span className="h-3 w-40 rounded bg-muted " />
            </div>
          ))}
        </div>
      )}
      {view && <ConnectionCatalog viewState={viewState} />}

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
  );
}

function AppsConnectionsContentDetails3({
  sectionState,
}: {
  sectionState: { snapshot: Parameters<typeof AppsConnectionsContent>[0]["snapshot"] };
}) {
  const { snapshot } = sectionState;
  return (
    snapshot.phase !== "ready" &&
    snapshot.phase !== "loading" && (
      <div role="alert" className="space-y-2 text-sm text-muted-foreground">
        <p>
          {snapshot.phase === "error"
            ? snapshot.message
            : snapshot.phase === "unavailable"
              ? snapshot.reason
              : "Provider management is unavailable on this host."}
        </p>
        <Button size="sm" variant="outline" onClick={() => void refreshProviders()}>
          Retry
        </Button>
      </div>
    )
  );
}
