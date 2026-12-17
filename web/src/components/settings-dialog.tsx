import { lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  BlocksIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  CpuIcon,
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  LayoutGridIcon,
  NetworkIcon,
  PaletteIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  MaskTheaterIcon,
  SunIcon,
  BrainIcon,
} from "@/components/icons";

import { getJson, post, relativeTime, type Preferences } from "@/lib/api";
import { effortOption } from "../../../src/shared/reasoning-effort";
import { settingsSources, useSetting } from "@/lib/settings-data";
import { cn } from "@/lib/utils";
import { useClientVersion } from "@/hooks/use-client-version";
import {
  pendingLabels,
  updateControl,
  updateStep,
  useDesktopUpdates,
} from "@/hooks/use-desktop-updates";
import {
  planStatus,
  startUpdateEverything,
  usePlanStep,
  useUpdatePlan,
} from "@/hooks/use-update-everything";
import { hostedHere, savePlan } from "@/lib/update-everything";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  useHasActiveWork,
  useMeta,
  useStoreSelector,
  useDiscoveryProjects,
} from "@/state/selectors";
import { Routines } from "@/components/routines";
import { ActAsSettings } from "@/components/act-as";
import { mobileWorkbenchQuery } from "@/lib/workbench";
import type { Meta } from "@/state/tot-store";
import { HostConnections } from "@/components/host-connections";
import { ProjectSettings } from "@/components/project-settings";
import { ModelPicker } from "@/components/model-picker";
import { usePreferences } from "@/components/preferences";
import { PushSettings } from "@/components/push-settings";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PanelLoadBoundary } from "@/components/panel-load-boundary";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const HapstackSettings = lazy(() =>
  import("@/components/hapstack-settings").then((module) => ({ default: module.HapstackSettings })),
);

const MemorySettings = lazy(() =>
  import("@/components/memory-settings").then((module) => ({ default: module.MemorySettings })),
);

const HostUpdateSettings = lazy(() =>
  import("@/components/host-update-settings").then((module) => ({
    default: module.HostUpdateSettings,
  })),
);

const WorkerEnvironments = lazy(() =>
  import("@/components/worker-environments").then((module) => ({
    default: module.WorkerEnvironments,
  })),
);

const TotHostLinksSettings = lazy(() =>
  import("@/components/tot-host-links").then((module) => ({
    default: module.TotHostLinksSettings,
  })),
);

const ProviderCoordinatorSettings = lazy(() =>
  import("@/components/provider-coordinator-settings").then((module) => ({
    default: module.ProviderCoordinatorSettings,
  })),
);

const TotChatSettings = lazy(() =>
  import("@/components/tot-chat-settings").then((module) => ({ default: module.TotChatSettings })),
);

const ThemeLibrary = lazy(() =>
  import("@/components/theme-picker").then((module) => ({ default: module.ThemeLibrary })),
);

const ThemeModePicker = lazy(() =>
  import("@/components/theme-picker").then((module) => ({ default: module.ThemeModePicker })),
);

const CustomStyleSettings = lazy(() =>
  import("@/components/custom-style-settings").then((module) => ({
    default: module.CustomStyleSettings,
  })),
);

const ProviderSettings = lazy(() =>
  import("@/components/provider-settings").then((module) => ({ default: module.ProviderSettings })),
);

const AppsConnections = lazy(() =>
  import("@/components/apps-connections").then((module) => ({ default: module.AppsConnections })),
);

const BrowserLoginSettings = lazy(() =>
  import("@/components/browser-login-settings").then((module) => ({
    default: module.BrowserLoginSettings,
  })),
);

export type SettingsTab =
  | "instructions"
  | "memory"
  | "tot"
  | "providers"
  | "apps"
  | "connection"
  | "workers"
  | "hapstack"
  | "browser"
  | "routines"
  | "actas"
  | "updates";

type SettingsPage = {
  tab: SettingsTab;
  label: string;
  icon: typeof SunIcon;
  /** Extra words people search for that the label does not contain. */
  keywords: string;
  /** One line under the page title saying what the page controls. */
  summary: string;
};

/** Grouped by what each page is about, so the list reads as three short sets instead of eleven rows. */
const settingsGroups: { label: string; pages: SettingsPage[] }[] = [
  {
    label: "Personal",
    pages: [
      {
        tab: "instructions",
        summary: "How Tot talks to you and what it keeps in mind.",
        label: "General",
        keywords:
          "name nickname conversation detailed replies progress updates notifications instructions custom",
        icon: SlidersHorizontalIcon,
      },
      {
        tab: "memory",
        summary: "What Tot has learned about you and your work.",
        label: "Memory",
        keywords: "memory learn learned remember preferences decisions facts forget direction",
        icon: BrainIcon,
      },
      {
        tab: "tot",
        summary: "Theme, colors and motion across the app.",
        label: "Appearance",
        keywords:
          "motion animation theme themes dark light system mode palette colors colours tot bot t3 code chat custom style css customize",
        icon: PaletteIcon,
      },
    ],
  },
  {
    label: "Workspace",
    pages: [
      {
        tab: "workers",
        summary: "Repositories Tot works in, and the storage they use.",
        label: "Projects",
        keywords:
          "repositories repos folders import t3 code connect delete remove storage clean cleanup disk space worktrees",
        icon: FolderIcon,
      },
      {
        tab: "actas",
        summary: "Personas and the commands they answer to.",
        label: "Personas",
        keywords: "personas bots commands",
        icon: MaskTheaterIcon,
      },
      {
        tab: "routines",
        summary: "Work Tot runs on a schedule.",
        label: "Routines",
        keywords: "schedule scheduled automation recurring once one time",
        icon: CalendarClockIcon,
      },
      {
        tab: "hapstack",
        summary: "Engineering workflows bundled with Tot.",
        label: "Hapstack",
        keywords: "workflows engineering bundle",
        icon: BlocksIcon,
      },
    ],
  },
  {
    label: "Integrations",
    pages: [
      {
        tab: "providers",
        summary: "Models Tot leads with and the accounts behind them.",
        label: "Providers",
        keywords: "models lead model codex claude gemini update sign in",
        icon: CpuIcon,
      },
      {
        tab: "apps",
        summary: "Plugins, tools and connected services.",
        label: "Apps & connections",
        keywords: "plugins tools skills mcp integrations",
        icon: LayoutGridIcon,
      },
      {
        tab: "browser",
        summary: "Sites Tot can use with your saved sign-ins.",
        label: "Browser",
        keywords: "sign-ins sign in cookies sessions",
        icon: GlobeIcon,
      },
    ],
  },
  {
    label: "System",
    pages: [
      {
        tab: "connection",
        summary: "This host, paired devices and where work runs.",
        label: "Host & devices",
        keywords:
          "devices pairing pair qr code tailscale host phone where work runs worker computers environments local remote linked tot hosts",
        icon: NetworkIcon,
      },
      {
        tab: "updates",
        summary: "Versions installed here and what is available.",
        label: "Updates",
        keywords: "version release install upgrade",
        icon: DownloadIcon,
      },
    ],
  },
];

const settingsPages = settingsGroups.flatMap((group) => group.pages);

// The selected page is raised out of its well (index.css .tot-settings-tab), like a project channel.
const navTriggerClass =
  "tot-settings-tab h-8 flex-none justify-start gap-2.5 rounded-lg border-0 px-2.5 text-ui font-normal text-foreground/75 shadow-none hover:bg-foreground/5 hover:text-foreground data-[state=active]:font-medium data-[state=active]:text-foreground dark:data-[state=active]:border-transparent [&_svg]:size-4 [&_svg]:text-muted-foreground data-[state=active]:[&_svg]:text-foreground";

const INSTRUCTIONS_MAX = 6000;

type SettingsDialogProps = {
  embedded?: boolean;
  initialAppsProvider?: string;
  onOpenProviderApps?: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
};

type SavePreferences = (next: Partial<Preferences>) => Promise<void>;

/**
 * Changes apply at once, as in T3's settings. Each save merges into the latest value sent, so quick
 * successive changes never overwrite each other with a stale copy.
 */
function usePreferenceSaver(onError: (message: string) => void, refresh: () => Promise<void>) {
  const { saved, setPreview } = usePreferences();
  const latest = useRef(saved);
  const inFlight = useRef(0);
  useEffect(() => {
    if (inFlight.current === 0) latest.current = saved;
  }, [saved]);
  return useCallback<SavePreferences>(
    async (next) => {
      const value = { ...latest.current, ...next };
      latest.current = value;
      setPreview(value);
      inFlight.current += 1;
      try {
        // The host merges this patch. A stale device must not overwrite another device's choices.
        await post("/api/preferences", next);
        await refresh();
      } catch (error) {
        onError(error instanceof Error ? error.message : "Settings were not saved.");
        latest.current = saved;
      } finally {
        inFlight.current -= 1;
        if (inFlight.current === 0) setPreview(null);
      }
    },
    [saved, setPreview, onError, refresh],
  );
}

/** Keep an opened page mounted for draft edits across tab switches. */
function SettingsPageBody({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? <PanelLoadBoundary>{children}</PanelLoadBoundary> : null;
}

function SettingsPages({
  open,
  embedded,
  wide,
  tab,
  onTabChange,
  onError,
  refresh,
  save,
  appsProvider,
  setAppsProvider,
  onOpenProviderApps,
}: Omit<SettingsDialogProps, "onOpenChange" | "initialAppsProvider"> & {
  wide: boolean;
  save: SavePreferences;
  appsProvider: string | null;
  setAppsProvider: (id: string | null) => void;
}) {
  const hapstack = useStoreSelector((state) => state.meta!.hapstack);
  const page = (value: SettingsTab, children: ReactNode) => {
    if (embedded) return value === tab ? <PanelLoadBoundary>{children}</PanelLoadBoundary> : null;
    const info = settingsPages.find((entry) => entry.tab === value)!;
    return (
      <TabsContent
        value={value}
        forceMount
        role={wide ? "tabpanel" : "region"}
        aria-labelledby={`settings-page-${value}`}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-background data-[state=inactive]:hidden",
          // Desktop: the page is an inset pane on the sidebar-toned frame, like the chat and work area.
          wide && "sm:my-2 sm:mr-2 sm:rounded-xl sm:border sm:border-border",
        )}
      >
        <header
          className={
            wide
              ? "tot-settings-page-header sticky top-0 z-10 bg-background/92 px-8 pt-5 pb-3.5 backdrop-blur-md"
              : "sr-only"
          }
        >
          <div className="flex max-w-[44rem] flex-col gap-0.5 pr-10">
            <h2
              id={`settings-page-${value}`}
              className="flex items-center gap-2 text-base font-semibold tracking-tight"
            >
              {info.label}
              {value === "apps" && (
                <Badge
                  variant="warning"
                  title="Experimental: apps and connections may be unstable."
                >
                  Alpha
                </Badge>
              )}
            </h2>
            <p className="text-ui-xs text-muted-foreground">{info.summary}</p>
          </div>
        </header>
        <div className="flex w-full max-w-[44rem] min-w-0 flex-col gap-7 px-4 pt-4 pb-10 sm:px-8 sm:pt-5">
          <SettingsPageBody active={open && tab === value}>{children}</SettingsPageBody>
        </div>
      </TabsContent>
    );
  };
  return (
    <>
      {page("instructions", <GeneralPage open={open} save={save} />)}
      {page("memory", <MemorySettings active={open && tab === "memory"} />)}
      {page("tot", <AppearancePage refresh={refresh} save={save} />)}
      {page(
        "providers",
        <ProvidersPage
          save={save}
          onError={onError}
          refresh={refresh}
          onOpenApps={(instanceId) => {
            if (onOpenProviderApps) return onOpenProviderApps(instanceId);
            setAppsProvider(instanceId);
            onTabChange("apps");
          }}
        />,
      )}
      {page(
        "apps",
        <AppsConnections
          active={open && tab === "apps"}
          instanceId={appsProvider}
          onInstanceChange={setAppsProvider}
          onOpenProviders={() => onTabChange("providers")}
        />,
      )}
      {page("connection", <HostDevicesPage onError={onError} />)}
      {page(
        "routines",
        open && tab === "routines" ? (
          <RoutineSettings onClose={() => onTabChange("instructions")} />
        ) : null,
      )}
      {page("actas", open && tab === "actas" ? <ActAsSettings /> : null)}
      {page("browser", <BrowserLoginSettings active={open && tab === "browser"} />)}
      {page("workers", <ProjectSettings compact={embedded} onError={onError} />)}
      {page("hapstack", <HapstackSettings hapstack={hapstack} save={save} onError={onError} />)}
      {page(
        "updates",
        <UpdatesPage
          active={open && tab === "updates"}
          includeClient={!embedded}
          onError={onError}
        />,
      )}
    </>
  );
}

function RoutineSettings({ onClose }: { onClose: () => void }) {
  const projects = useDiscoveryProjects();
  return <Routines embedded projects={projects} onClose={onClose} />;
}

export function SettingsDialog({
  open,
  onOpenChange,
  embedded = false,
  initialAppsProvider,
  onOpenProviderApps,
  tab: requestedTab,
  onTabChange,
  onError,
  refresh,
}: SettingsDialogProps) {
  const mobile = useMediaQuery(mobileWorkbenchQuery);
  const tab = deriveSettingsDialogTab(mobile, requestedTab);
  const wide = useMediaQuery("(min-width: 640px)");
  const save = usePreferenceSaver(onError, refresh);
  const [appsProvider, setAppsProvider] = useState<string | null>(initialAppsProvider ?? null);
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visiblePages = deriveSettingsDialogVisiblePages(mobile, terms);
  const visiblePageSet = new Set(visiblePages);
  const pages = (
    <SettingsPages
      open={open}
      embedded={embedded}
      wide={wide}
      tab={tab}
      onTabChange={onTabChange}
      onError={onError}
      refresh={refresh}
      save={save}
      appsProvider={appsProvider}
      setAppsProvider={setAppsProvider}
      onOpenProviderApps={onOpenProviderApps}
    />
  );
  if (embedded) return pages;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-settings-dialog
        className="tot-settings-frame flex h-[min(46rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 max-sm:top-[calc(var(--tot-viewport-top,0px)+var(--tot-safe-top)+0.5rem)] max-sm:h-[calc(var(--tot-viewport-height)-var(--tot-safe-top)-var(--tot-safe-bottom)-1rem)] max-sm:max-w-[calc(100%-1rem)] max-sm:translate-y-0 max-sm:transition-none sm:max-w-[60rem] [&>[data-slot=dialog-close]]:top-3.5 [&>[data-slot=dialog-close]]:right-3.5 [&>[data-slot=dialog-close]]:z-20"
      >
        <DialogDescription className="sr-only">
          Preferences, appearance, models, connections and updates.
        </DialogDescription>
        <Tabs
          orientation={wide ? "vertical" : "horizontal"}
          value={tab}
          onValueChange={(value) => onTabChange(value as SettingsTab)}
          className="min-h-0 flex-1 gap-0 sm:flex-row"
        >
          <nav className="flex min-h-0 min-w-0 max-w-full shrink-0 flex-col border-b sm:w-52 sm:border-b-0 lg:w-56">
            <DialogTitle className="px-5 pt-4 pb-3 text-base font-semibold tracking-tight pointer-coarse:pt-6 sm:px-4 sm:pt-5">
              Settings
            </DialogTitle>
            {wide && (
              <div className="px-2.5 pb-3">
                {/* The icon is centred on the input alone, not on the padded wrapper. */}
                <div className="relative">
                  <SearchIcon
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && visiblePages[0])
                        onTabChange(visiblePages[0].tab);
                    }}
                    placeholder="Search settings"
                    aria-label="Search settings"
                    className="h-8 pl-8 text-ui"
                  />
                </div>
              </div>
            )}
            {wide ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-2.5 pb-3">
                {visiblePages.length === 0 && (
                  <p className="px-2.5 text-ui-xs text-muted-foreground">No settings match.</p>
                )}
                {settingsGroups
                  .filter((group) => group.pages.some((page) => visiblePageSet.has(page)))
                  .map((group) => (
                    <div key={group.label} className="flex flex-col gap-1">
                      <p className="px-2.5 pt-1 pb-1 text-[10.5px] font-semibold tracking-[0.14em] text-muted-foreground/75 uppercase">
                        {group.label}
                      </p>
                      <TabsList
                        aria-label={group.label}
                        className="h-auto w-full items-stretch gap-px rounded-xl p-1"
                      >
                        {group.pages
                          .filter((page) => visiblePageSet.has(page))
                          .map(({ tab: value, label, icon: Icon }) => (
                            <TabsTrigger key={value} value={value} className={navTriggerClass}>
                              <Icon />
                              {label}
                            </TabsTrigger>
                          ))}
                      </TabsList>
                    </div>
                  ))}
              </div>
            ) : (
              <div className="px-4 pb-3">
                <label htmlFor="settings-section" className="sr-only">
                  Settings section
                </label>
                <Select value={tab} onValueChange={(value) => onTabChange(value as SettingsTab)}>
                  <SelectTrigger
                    id="settings-section"
                    className="w-full min-w-0 data-[size=default]:h-11"
                  >
                    <SelectValue />
                    {tab === "apps" && (
                      <Badge
                        variant="warning"
                        title="Experimental: apps and connections may be unstable."
                      >
                        Alpha
                      </Badge>
                    )}
                  </SelectTrigger>
                  <SelectContent
                    position="popper"
                    align="start"
                    collisionPadding={16}
                    className="w-(--radix-select-trigger-width) max-w-[calc(100vw-2rem)]"
                  >
                    {settingsGroups.map((group) => (
                      <SelectGroup key={group.label}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.pages
                          .filter((page) => !mobile || page.tab !== "browser")
                          .map(({ tab: value, label }) => (
                            <SelectItem key={value} value={value} className="min-h-11">
                              {label}
                            </SelectItem>
                          ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="hidden px-3 pt-2 pb-3.5 sm:block">
              <VersionLine />
            </div>
          </nav>
          {pages}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** This host and its devices, the computers that run work, then other Tot hosts. */
function HostDevicesPage({ onError }: { onError: (message: string) => void }) {
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  const manage = machines?.host.canManageDevices ?? false;
  return (
    <>
      <HostConnections onError={onError} />
      <WorkerEnvironments manage={manage} onError={onError} />
      <TotHostLinksSettings manage={manage} onError={onError} />
    </>
  );
}

/**
 * One quiet, centered "vX.Y.Z". When this app and its host differ, the line names both in its
 * tooltip and accessible label; the Updates page shows each version in full.
 */
function VersionLine() {
  const { version: app, label: appLabel } = useClientVersion();
  const host = useStoreSelector((state) => state.meta?.service?.version ?? null);
  const shown = app ?? host;
  const mismatch = Boolean(app && host && app !== host);
  const detail = mismatch ? `${appLabel} v${app} · Host v${host}` : undefined;
  const line = (
    <p
      data-slot="settings-version"
      className="flex items-center justify-center gap-1.5 text-center text-ui-2xs leading-4 text-muted-foreground/70 tabular-nums"
      {...(mismatch ? { tabIndex: 0, "aria-label": `Versions differ: ${detail}` } : {})}
    >
      {mismatch && <span aria-hidden className="size-1.5 rounded-full bg-(--tot-waiting)" />}
      {shown ? `v${shown}` : "Version unknown"}
    </p>
  );
  if (!mismatch) return line;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{line}</TooltipTrigger>
      <TooltipContent side="top">{detail}</TooltipContent>
    </Tooltip>
  );
}

/** What Tot calls you. Tot asks once and remembers it; this is where you see or change it. */
function OwnerNameRow({ open }: { open: boolean }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    void getJson<{ name: string | null }>("/api/profile/name")
      .then((result) => {
        if (!current) return;
        setSaved(result.name);
        setName(result.name ?? "");
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [open]);
  function commit() {
    const next = name.trim();
    if (!next || next === saved) return setName(saved ?? "");
    setError(null);
    void post<{ name: string | null }>("/api/profile/name", { name: next })
      .then((result) => {
        setSaved(result.name);
        setName(result.name ?? next);
      })
      .catch((failure: unknown) => {
        setName(saved ?? "");
        setError(failure instanceof Error ? failure.message : "Tot couldn’t save your name.");
      });
  }
  return (
    <SettingsRow
      title={<label htmlFor="owner-name">Your name</label>}
      description={
        error ??
        (saved
          ? "What Tot calls you. You can also tell Tot in chat."
          : "Tot will ask when you first chat, or set it here.")
      }
      control={
        <Input
          id="owner-name"
          maxLength={80}
          value={name}
          placeholder="Your name"
          onChange={(event) => setName(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          className="w-40 max-w-full"
        />
      }
    />
  );
}

function GeneralPage({ open, save }: { open: boolean; save: SavePreferences }) {
  const { prefs, saved } = usePreferences();
  const [name, setName] = useState(saved.nickname);
  useEffect(() => setName(saved.nickname), [saved.nickname]);
  const nameValid = validName(name.trim());
  function commitName() {
    const next = name.trim();
    if (!validName(next)) return setName(saved.nickname);
    setName(next);
    if (next !== saved.nickname) void save({ nickname: next });
  }
  return (
    <>
      <SettingsSection title="Conversation">
        <OwnerNameRow open={open} />
        <SettingsRow
          title={<label htmlFor="nickname">Assistant name</label>}
          control={
            <Input
              id="nickname"
              maxLength={32}
              value={name}
              aria-invalid={!nameValid || undefined}
              onChange={(event) => setName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              className="w-40 max-w-full"
            />
          }
        />
        <SettingsRow
          title={<label htmlFor="detailed-replies">Detailed replies</label>}
          control={
            <Switch
              id="detailed-replies"
              checked={prefs.detailedReplies}
              onCheckedChange={(detailedReplies) => void save({ detailedReplies })}
            />
          }
        />
        <SettingsRow
          title={<label htmlFor="progress-updates">Progress updates</label>}
          control={
            <Switch
              id="progress-updates"
              checked={prefs.progressUpdates}
              onCheckedChange={(progressUpdates) => void save({ progressUpdates })}
            />
          }
        />
        <SettingsRow
          title={<label htmlFor="prompt-suggestions">Suggest my next message</label>}
          description="After Tot replies, an empty composer shows a likely next message. Press Tab to use it. Each suggestion uses a little of your plan."
          control={
            <Switch
              id="prompt-suggestions"
              checked={prefs.promptSuggestions}
              onCheckedChange={(promptSuggestions) => void save({ promptSuggestions })}
            />
          }
        />
        <PushSettings />
      </SettingsSection>
      <InstructionsSection open={open} saved={saved.customInstructions} save={save} />
    </>
  );
}

/** A hosting app updates as one product. Controllers can update their host and local app together. */
function UpdatesPage({
  active,
  includeClient,
  onError,
}: {
  active: boolean;
  includeClient: boolean;
  onError: (message: string) => void;
}) {
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  const manage = machines?.host.canManageDevices ?? false;
  const [hostOffer, setHostOffer] = useState<{ version: string; instanceId: string } | null>(null);
  return (
    <>
      {includeClient && manage && (
        <UpdateEverythingSection hostOffer={hostOffer} onError={onError} />
      )}
      {includeClient && !hostedHere() && <AppUpdateSection active={active} />}
      <HostUpdateSettings
        active={active}
        manage={manage}
        onError={onError}
        onOffer={setHostOffer}
      />
    </>
  );
}

/**
 * One step for a client computer and its host: the host updates first, then this app. Shown only
 * on a client, because the hosting desktop's own app update already updates its backend.
 */
function UpdateEverythingSection({
  hostOffer,
  onError,
}: {
  hostOffer: { version: string; instanceId: string } | null;
  onError: (message: string) => void;
}) {
  const { supported, state } = useDesktopUpdates();
  const plan = useUpdatePlan();
  const step = usePlanStep();
  const [starting, setStarting] = useState(false);
  if (!supported || hostedHere()) return null;
  const status = planStatus(plan, step);
  const appBehind = Boolean(hostOffer && state && state.currentVersion !== hostOffer.version);
  if (!plan && !(hostOffer && appBehind)) return null;
  const failed = step?.kind === "host-failed";
  return (
    <SettingsSection title="All computers">
      <SettingsRow
        title={
          plan
            ? `Updating to v${plan.version}`
            : `Update this app and the host to v${hostOffer!.version}`
        }
        description={
          status ? (
            <span role="status" className={cn(failed && "text-destructive")}>
              {status}
            </span>
          ) : (
            "The hosting computer updates first, then this app installs and restarts. Active work pauses and resumes."
          )
        }
        control={
          plan ? (
            failed ? (
              <Button size="sm" variant="outline" onClick={() => savePlan(null)}>
                Dismiss
              </Button>
            ) : (
              <Spinner aria-label="Update in progress" />
            )
          ) : (
            <Button
              size="sm"
              disabled={starting}
              onClick={() => {
                setStarting(true);
                void startUpdateEverything(hostOffer!.version, hostOffer!.instanceId)
                  .catch((error) =>
                    onError(error instanceof Error ? error.message : "The update did not start."),
                  )
                  .finally(() => setStarting(false));
              }}
            >
              {starting && <Spinner data-icon="inline-start" />}
              Update everything
            </Button>
          )
        }
      />
    </SettingsSection>
  );
}

/** Installed-app version and update status; the header button owns the quick download/install path. */
export function AppUpdateSection({ active }: { active: boolean }) {
  const client = useClientVersion();
  const { supported, state, error, run, press, pendingAction } = useDesktopUpdates();
  const checkedOnOpen = useRef(false);
  useEffect(() => {
    if (!active) {
      checkedOnOpen.current = false;
      return;
    }
    if (!supported || !state || checkedOnOpen.current) return;
    checkedOnOpen.current = true;
    if (
      state.phase === "idle" ||
      state.phase === "current" ||
      (state.phase === "error" && state.errorContext === "check")
    )
      void run("check");
  }, [active, supported, state, run]);
  if (!supported || !state)
    return (
      <SettingsSection title="This app">
        <SettingsRow
          title={
            <span className="inline-flex items-baseline gap-2">
              <span>Version</span>
              <code className="text-xs font-medium text-muted-foreground">
                {client.version ? `v${client.version}` : "unknown"}
              </code>
            </span>
          }
          description="Stable release channel."
        />
      </SettingsSection>
    );
  const step = updateStep(state);
  const control = updateControl(state);
  const checked = state.checkedAt
    ? ` · checked ${relativeTime(new Date(state.checkedAt).toISOString())}`
    : "";
  const status = deriveAppUpdateSectionStatus(error, state, step, checked);
  return (
    <SettingsSection title="This app">
      <SettingsRow
        title={
          <span className="inline-flex items-baseline gap-2">
            <span>Version</span>
            <code className="text-xs font-medium text-muted-foreground">
              v{state.currentVersion}
            </code>
          </span>
        }
        description={
          <>
            <span
              role="status"
              className={cn(
                (error ||
                  state.hostUpdate?.phase === "error" ||
                  (!state.hostUpdate && state.phase === "error")) &&
                  "text-destructive",
              )}
            >
              {status}
            </span>
            <span className="block">Stable release channel.</span>
          </>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!control.action}
            aria-disabled={pendingAction ? true : undefined}
            aria-busy={Boolean(pendingAction) || !control.action}
            onClick={() => !pendingAction && control.action && press(control.action)}
          >
            {(pendingAction || !control.action) && <Spinner />}
            {pendingAction ? pendingLabels[pendingAction] : control.label}
          </Button>
        }
      />
    </SettingsSection>
  );
}

/** Saves when the field loses focus, so typing never sends a request per keystroke. */
function InstructionsSection({
  open,
  saved,
  save,
}: {
  open: boolean;
  saved: string;
  save: SavePreferences;
}) {
  const [text, setText] = useState(saved);
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [history, setHistory] = useState<{ text: string; replacedAt: string }[]>([]);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) setText(saved);
    wasOpen.current = open;
  }, [open, saved]);
  // Each save of a changed text records the one it replaced, so a re-read follows every save.
  useEffect(() => {
    if (!open) return;
    let current = true;
    getJson<{ history: { text: string; replacedAt: string }[] }>("/api/instruction-history")
      .then((value) => current && setHistory(value.history))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [open, saved]);
  async function commit(next = text) {
    if (next === saved) return;
    setStatus("saving");
    await save({ customInstructions: next });
    setStatus("saved");
  }
  return (
    <SettingsSection
      title="Instructions"
      action={
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {text !== saved
            ? "Unsaved"
            : status === "saving"
              ? "Saving…"
              : status === "saved"
                ? "Saved"
                : ""}
        </span>
      }
    >
      <div className="flex flex-col gap-1 p-2">
        <Textarea
          id="custom-instructions"
          aria-label="Instructions"
          value={text}
          maxLength={INSTRUCTIONS_MAX}
          onChange={(event) => {
            setText(event.target.value);
            setStatus("idle");
          }}
          onBlur={() => void commit()}
          placeholder="Prefer small PRs, explain unfamiliar terms…"
          className="min-h-28 resize-y border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        {text.length > INSTRUCTIONS_MAX * 0.8 && (
          <p className="self-end px-2 text-xs text-muted-foreground tabular-nums">
            {text.length}/{INSTRUCTIONS_MAX}
          </p>
        )}
        {history.length > 0 && (
          <details className="group border-t px-2 pt-2" data-slot="instruction-history">
            <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronDownIcon
                aria-hidden
                className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
              />
              Earlier versions
              <span className="tabular-nums">{history.length}</span>
            </summary>
            <ul className="flex flex-col gap-1 py-2">
              {history.map((entry) => (
                <li
                  key={entry.replacedAt}
                  className="flex items-start gap-3 rounded-md px-2 py-1.5 hover:bg-muted/50"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-ui-2xs text-muted-foreground">
                      Replaced {relativeTime(entry.replacedAt)}
                    </p>
                    <p className="line-clamp-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {entry.text}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label={`Restore the instructions replaced ${relativeTime(entry.replacedAt)}`}
                    onClick={() => {
                      setText(entry.text);
                      void commit(entry.text);
                    }}
                  >
                    Restore
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </SettingsSection>
  );
}

function validName(name: string) {
  return (
    name === name.trim() &&
    name.length >= 1 &&
    name.length <= 32 &&
    ![...name].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
    })
  );
}

function AppearancePage({
  save,
  refresh,
}: {
  save: SavePreferences;
  refresh: () => Promise<void>;
}) {
  const { prefs, saved } = usePreferences();
  const palettes = { light: prefs.lightPalette, dark: prefs.darkPalette };
  return (
    <>
      <SettingsSection title="Mode" bare>
        <ThemeModePicker
          value={prefs.theme}
          palettes={palettes}
          onChange={(theme) => void save({ theme })}
        />
      </SettingsSection>

      <SettingsSection
        title="Theme"
        description="Choose a theme for light and dark, or one of its swatches for that mode only."
        bare
      >
        <ThemeLibrary
          value={palettes}
          onChange={(next) => void save({ lightPalette: next.light, darkPalette: next.dark })}
        />
      </SettingsSection>

      <SettingsSection title="Motion">
        <SettingsRow
          title={<label htmlFor="motion">Animate the marble</label>}
          description="Follows your system’s reduced motion setting."
          control={
            <Switch
              id="motion"
              checked={prefs.motion}
              onCheckedChange={(motion) => void save({ motion })}
            />
          }
        />
      </SettingsSection>

      <CustomStyleSettings
        css={saved.themeCss ?? ""}
        canUndo={saved.themeCssCanUndo}
        refresh={refresh}
      />
    </>
  );
}

function ProvidersPage({
  save,
  onError,
  refresh,
  onOpenApps,
}: {
  save: SavePreferences;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
  onOpenApps: (instanceId: string) => void;
}) {
  const state = useMeta();
  const activeWork = useHasActiveWork();
  return (
    <>
      <SettingsSection title="Model">
        <SettingsRow
          title={<label htmlFor="settings-model">Lead model</label>}
          description={activeWork ? "Locked while work is running." : undefined}
          control={
            <ModelPicker
              id="settings-model"
              onError={onError}
              onChanged={() => void refresh()}
              size="default"
              className="w-56 justify-between border border-input bg-background/40 hover:bg-muted dark:bg-input/30"
              locked={activeWork ? "Finish or reconcile the current work first." : null}
            />
          }
        />
        <ProjectBotModelSetting state={state} save={save} />
      </SettingsSection>
      <ProviderCoordinatorSettings status={state.coordinator} onError={onError} refresh={refresh} />
      <TotChatSettings onError={onError} refresh={refresh} />
      <ProviderSettings onError={onError} onOpenApps={onOpenApps} />
    </>
  );
}

function ProjectBotModelSetting({ state, save }: { state: Meta; save: SavePreferences }) {
  const { prefs } = usePreferences();
  const selected = prefs.projectBotModel;
  const choices = (state.coordinator?.composerCatalog?.providers ?? [])
    .filter((provider) => provider.canRunChildTask)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        providerId: provider.providerInstanceId,
        modelId: model.id,
        label: `${provider.displayName ?? provider.providerInstanceId} · ${model.label ?? model.id}`,
        reasoning: effortOption(model),
      })),
    );
  const key = (choice: Pick<(typeof choices)[number], "providerId" | "modelId">) =>
    JSON.stringify([choice.providerId, choice.modelId]);
  const value = selected ? key(selected) : "follow-tot";
  const activeChoice = choices.find((choice) => key(choice) === value);
  const reasoning = activeChoice?.reasoning;
  const effort = reasoning && selected?.options?.[reasoning.id];
  return (
    <>
      <SettingsRow
        title={<label htmlFor="project-bot-model">Project bot model</label>}
        description="Applies to new project bot turns. Follow Tot uses the lead model."
        control={
          <Select
            value={value}
            onValueChange={(next) => {
              const choice = choices.find((item) => key(item) === next);
              if (next === "follow-tot") void save({ projectBotModel: null });
              else if (choice)
                void save({
                  projectBotModel: { providerId: choice.providerId, modelId: choice.modelId },
                });
            }}
          >
            <SelectTrigger id="project-bot-model" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="follow-tot">Follow Tot</SelectItem>
              {selected && !activeChoice && (
                <SelectItem value={value} disabled>
                  {selected.modelId} (unavailable)
                </SelectItem>
              )}
              {choices.map((choice) => (
                <SelectItem key={key(choice)} value={key(choice)}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {selected && reasoning && (
        <SettingsRow
          title={<label htmlFor="project-bot-reasoning">{reasoning.label}</label>}
          description="Default for project bots without their own model settings."
          control={
            <Select
              value={reasoning.options.some((choice) => choice.id === effort) ? (effort ?? "") : ""}
              onValueChange={(id) =>
                void save({
                  projectBotModel: { ...selected, options: { [reasoning.id]: id } },
                })
              }
            >
              <SelectTrigger id="project-bot-reasoning" className="w-56">
                <SelectValue placeholder="Provider default" />
              </SelectTrigger>
              <SelectContent>
                {reasoning.options.map((choice) => (
                  <SelectItem key={choice.id} value={choice.id}>
                    {choice.label ?? choice.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      )}
    </>
  );
}

function deriveAppUpdateSectionStatus(
  error: string | null,
  state: import("../../../desktop/updates.ts").UpdateState,
  step: import("@/hooks/use-desktop-updates").UpdateStep | null,
  checked: string,
): string {
  return (
    error ??
    state.hostUpdate?.reason ??
    (state.phase === "error" ? (state.error ?? "The update failed. Try again.") : undefined) ??
    (state.phase === "checking"
      ? "Checking for updates…"
      : step === "downloading"
        ? state.downloadStage === "authorizing"
          ? `Preparing the download for v${state.version}…`
          : `Downloading v${state.version}${typeof state.progress === "number" ? ` · ${state.progress}%` : "…"}`
        : step === "installing"
          ? `Installing v${state.version} · ${updateControl(state).label}`
          : step === "install"
            ? `v${state.version} is downloaded and ready to install.`
            : step
              ? `Outdated · v${state.version} is available.`
              : state.phase === "current"
                ? `Up to date${checked}`
                : "Not checked yet.")
  );
}

function deriveSettingsDialogVisiblePages(mobile: boolean, terms: string[]): SettingsPage[] {
  return settingsPages.filter(
    (page) =>
      (!mobile || page.tab !== "browser") &&
      terms.every((term) => `${page.label} ${page.keywords}`.toLowerCase().includes(term)),
  );
}

function deriveSettingsDialogTab(mobile: boolean, requestedTab: SettingsTab): SettingsTab {
  return mobile && requestedTab === "browser" ? "instructions" : requestedTab;
}
