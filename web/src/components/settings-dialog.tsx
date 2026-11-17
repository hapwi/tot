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
  MonitorIcon,
  MoonIcon,
  NetworkIcon,
  PaletteIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  MaskTheaterIcon,
  SunIcon,
} from "@/components/icons";

import {
  getJson,
  post,
  relativeTime,
  type HapstackInfo,
  type Preferences,
  type Theme,
} from "@/lib/api";
import { appearances, colors, companionArt, companionColors, devLook } from "@/lib/companion";
import { settingsSources, useSetting } from "@/lib/settings-data";
import { resolveCompanionChoices, type CompanionChoices } from "../../../src/shared/companion.ts";
import { cn } from "@/lib/utils";
import { useClientVersion } from "@/hooks/use-client-version";
import { updateControl, updateStep, useDesktopUpdates } from "@/hooks/use-desktop-updates";
import {
  planStatus,
  startUpdateEverything,
  usePlanStep,
  useUpdatePlan,
} from "@/hooks/use-update-everything";
import { hostedHere, savePlan } from "@/lib/update-everything";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useHasActiveWork, useMeta, useDiscoveryProjects } from "@/state/selectors";
import { Routines } from "@/components/routines";
import { ActAsSettings } from "@/components/act-as";
import { mobileWorkbenchQuery } from "@/lib/workbench";
import type { Meta } from "@/state/tot-store";
import { Companion } from "@/components/companion";
import type { CompanionMood } from "@/lib/companion-mood";
import { HostConnections } from "@/components/host-connections";
import { ProjectSettings } from "@/components/project-settings";
import { WorkerEnvironments } from "@/components/worker-environments";
import { TotHostLinksSettings } from "@/components/tot-host-links";
import { HostUpdateSettings } from "@/components/host-update-settings";
import { ModelPicker } from "@/components/model-picker";
import { usePreferences } from "@/components/preferences";
import { ProviderCoordinatorSettings } from "@/components/provider-coordinator-settings";
import { PushSettings } from "@/components/push-settings";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { TotChatSettings } from "@/components/tot-chat-settings";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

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
};

/** Grouped by what each page is about, so the list reads as three short sets instead of eleven rows. */
const settingsGroups: { label: string; pages: SettingsPage[] }[] = [
  {
    label: "Personal",
    pages: [
      {
        tab: "instructions",
        label: "General",
        keywords:
          "conversation detailed replies progress updates notifications instructions custom",
        icon: SlidersHorizontalIcon,
      },
      {
        tab: "tot",
        label: "Appearance",
        keywords: "theme dark light system companion color colour name motion pebble loop drop",
        icon: PaletteIcon,
      },
    ],
  },
  {
    label: "Workspace",
    pages: [
      {
        tab: "workers",
        label: "Projects",
        keywords: "repositories repos folders import worker computers environments",
        icon: FolderIcon,
      },
      {
        tab: "actas",
        label: "Personas",
        keywords: "personas bots commands",
        icon: MaskTheaterIcon,
      },
      {
        tab: "routines",
        label: "Routines",
        keywords: "schedule scheduled automation recurring once one time",
        icon: CalendarClockIcon,
      },
      {
        tab: "hapstack",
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
        label: "Providers",
        keywords: "models lead model codex claude gemini update sign in",
        icon: CpuIcon,
      },
      {
        tab: "apps",
        label: "Apps & connections",
        keywords: "plugins tools skills mcp integrations",
        icon: LayoutGridIcon,
      },
      {
        tab: "browser",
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
        label: "Host & devices",
        keywords: "devices pairing pair qr code tailscale host phone",
        icon: NetworkIcon,
      },
      {
        tab: "updates",
        label: "Updates",
        keywords: "version release install upgrade",
        icon: DownloadIcon,
      },
    ],
  },
];

const settingsPages = settingsGroups.flatMap((group) => group.pages);

const navTriggerClass =
  "h-8 flex-none justify-start gap-2.5 rounded-lg border-0 px-2.5 text-ui font-normal text-muted-foreground shadow-none hover:bg-accent/70 hover:text-foreground data-active:bg-accent data-active:font-medium data-active:text-foreground data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-accent [&_svg]:size-4 [&_svg]:opacity-80 data-active:[&_svg]:opacity-100";

const themes: { value: Theme; label: string; icon: typeof SunIcon }[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: MonitorIcon },
];

const INSTRUCTIONS_MAX = 6000;

type SettingsDialogProps = {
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

export function SettingsDialog({
  open,
  onOpenChange,
  tab: requestedTab,
  onTabChange,
  onError,
  refresh,
}: SettingsDialogProps) {
  const state = useMeta();
  const projects = useDiscoveryProjects();
  const mobile = useMediaQuery(mobileWorkbenchQuery);
  const tab = deriveSettingsDialogTab(mobile, requestedTab);
  const client = useClientVersion();
  const wide = useMediaQuery("(min-width: 640px)");
  const save = usePreferenceSaver(onError, refresh);
  const [appsProvider, setAppsProvider] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visiblePages = deriveSettingsDialogVisiblePages(mobile, terms);
  const visiblePageSet = new Set(visiblePages);
  const page = (value: SettingsTab, children: ReactNode) => {
    const info = settingsPages.find((entry) => entry.tab === value)!;
    return (
      <TabsContent
        value={value}
        forceMount
        role={wide ? "tabpanel" : "region"}
        aria-labelledby={`settings-page-${value}`}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-background data-[state=inactive]:hidden"
      >
        <header className={wide ? "sticky top-0 z-10 bg-background px-8 pt-7 pb-4" : "sr-only"}>
          <div className="flex max-w-[42rem] flex-col gap-1 pr-10 sm:pr-6">
            <h2
              id={`settings-page-${value}`}
              className="flex items-center gap-2.5 text-xl font-medium"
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
          </div>
        </header>
        <div className="flex w-full max-w-[46rem] flex-col gap-7 px-5 pt-5 pb-10 sm:px-8 sm:pt-3">
          <SettingsPageBody active={open && tab === value}>{children}</SettingsPageBody>
        </div>
      </TabsContent>
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-settings-dialog
        className="flex h-[min(46rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 max-sm:top-[calc(var(--tot-viewport-top,0px)+var(--tot-safe-top)+0.5rem)] max-sm:h-[calc(var(--tot-viewport-height)-var(--tot-safe-top)-var(--tot-safe-bottom)-1rem)] max-sm:max-w-[calc(100%-1rem)] max-sm:translate-y-0 max-sm:transition-none sm:max-w-[60rem] [&>[data-slot=dialog-close]]:top-3.5 [&>[data-slot=dialog-close]]:right-3.5 [&>[data-slot=dialog-close]]:z-20"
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
          <nav className="flex min-h-0 min-w-0 max-w-full shrink-0 flex-col border-b bg-sidebar sm:w-56 sm:border-r sm:border-b-0 dark:bg-(--tot-bench)">
            <DialogTitle className="px-5 pt-4 pb-3 text-base font-medium pointer-coarse:pt-6 sm:pb-4">
              Settings
            </DialogTitle>
            {wide && (
              <div className="px-3 pb-4">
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
                    className="h-8 bg-background pl-8 text-ui"
                  />
                </div>
              </div>
            )}
            {wide ? (
              <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-3 pb-3">
                {visiblePages.length === 0 && (
                  <p className="px-2.5 text-ui-xs text-muted-foreground">No settings match.</p>
                )}
                {settingsGroups
                  .filter((group) => group.pages.some((page) => visiblePageSet.has(page)))
                  .map((group) => (
                    <div key={group.label} className="flex flex-col gap-1">
                      <p className="px-2.5 pb-1 text-xs text-muted-foreground">{group.label}</p>
                      <TabsList
                        aria-label={group.label}
                        className="h-auto w-full items-stretch gap-0.5 bg-transparent p-0"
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
            <div className="hidden border-t px-3 py-3 sm:block">
              <VersionLine
                app={client.version}
                appLabel={client.label}
                host={state.service?.version ?? null}
              />
            </div>
          </nav>
          {page("instructions", <GeneralPage open={open} save={save} />)}
          {page(
            "tot",
            <AppearancePage
              save={save}
              choices={resolveCompanionChoices(state.companionChoices)}
            />,
          )}
          {page(
            "providers",
            <ProvidersPage
              state={state}
              onError={onError}
              refresh={refresh}
              onOpenApps={(instanceId) => {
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
          {page("connection", <HostConnections onError={onError} />)}
          {page(
            "routines",
            open && tab === "routines" ? (
              <Routines embedded projects={projects} onClose={() => onTabChange("instructions")} />
            ) : null,
          )}
          {page("actas", open && tab === "actas" ? <ActAsSettings /> : null)}
          {page("browser", <BrowserLoginSettings active={open && tab === "browser"} />)}
          {page("workers", <ProjectsPage onError={onError} />)}
          {page(
            "hapstack",
            <HapstackPage hapstack={state.hapstack} save={save} onError={onError} />,
          )}
          {page("updates", <UpdatesPage active={open && tab === "updates"} onError={onError} />)}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** Repository folders, then the computers that run their work. */
function ProjectsPage({ onError }: { onError: (message: string) => void }) {
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  return (
    <>
      <ProjectSettings onError={onError} />
      <TotHostLinksSettings manage={machines?.host.canManageDevices ?? false} onError={onError} />
      <WorkerEnvironments manage={machines?.host.canManageDevices ?? false} onError={onError} />
    </>
  );
}

/** One quiet line when app and host match; both, labelled, when they differ. */
function VersionLine({
  app,
  appLabel,
  host,
}: {
  app: string | null;
  appLabel: string;
  host: string | null;
}) {
  const rows =
    app && host && app !== host
      ? [
          [appLabel, app],
          ["Host", host],
        ]
      : [["Tot", app ?? host]];
  return (
    <dl className="flex flex-col gap-0.5 px-2.5 text-ui-2xs leading-4 text-muted-foreground/70">
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 gap-1.5">
          <dt className="shrink-0">{label}</dt>
          <dd className="truncate tabular-nums" title={value ?? undefined}>
            {value ? `v${value}` : "unknown"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function GeneralPage({ open, save }: { open: boolean; save: SavePreferences }) {
  const { prefs, saved } = usePreferences();
  return (
    <>
      <SettingsSection title="Conversation">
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
function UpdatesPage({ active, onError }: { active: boolean; onError: (message: string) => void }) {
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  const manage = machines?.host.canManageDevices ?? false;
  const [hostOffer, setHostOffer] = useState<{ version: string; instanceId: string } | null>(null);
  return (
    <>
      {manage && <UpdateEverythingSection hostOffer={hostOffer} onError={onError} />}
      {!hostedHere() && <AppUpdateSection active={active} />}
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
  const { supported, state, error, run } = useDesktopUpdates();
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
            onClick={() => control.action && void run(control.action)}
          >
            {control.label}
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

function AppearancePage({ save, choices }: { save: SavePreferences; choices: CompanionChoices }) {
  const { prefs, saved, reducedMotion } = usePreferences();
  const [name, setName] = useState(saved.nickname);
  const [previewMood, setPreviewMood] = useState<CompanionMood>("idle");
  useEffect(() => setName(saved.nickname), [saved.nickname]);
  const nameValid = validName(name.trim());
  function commitName() {
    const next = name.trim();
    if (!validName(next)) return setName(saved.nickname);
    setName(next);
    if (next !== saved.nickname) void save({ nickname: next });
  }
  // A host that cannot save a choice keeps its button, disabled, with one plain explanation.
  const availableAppearances = new Set(choices.appearances);
  const availableColors = new Set(choices.colors);
  const unavailable = [
    ...appearances
      .filter((appearance) => !availableAppearances.has(appearance))
      .map((appearance) => companionArt[appearance].label),
    ...(colors.some((color) => !availableColors.has(color)) ? ["more colors"] : []),
  ];
  return (
    <>
      <div className="flex items-center gap-4 tot-card p-4">
        <Companion
          className="size-16"
          color={prefs.color}
          mood={previewMood}
          shadow
          label={`Preview of ${name || "Tot"}`}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor="nickname" className="text-xs text-muted-foreground">
            Name
          </label>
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
            className="h-9 w-full max-w-64 text-base font-medium"
          />
          {devLook && (
            <p className="text-xs text-muted-foreground">
              This development build appears as {devLook.nickname} in yellow. Your choices here
              still save and show in the preview.
            </p>
          )}
        </div>
      </div>

      <SettingsSection title="Companion">
        <SettingsRow title="Preview expression">
          <ToggleGroup
            type="single"
            size="sm"
            value={previewMood}
            aria-label="Preview expression"
            onValueChange={(value) => value && setPreviewMood(value as CompanionMood)}
          >
            {(
              [
                ["idle", "Idle"],
                ["working", "Working"],
                ["waiting", "Waiting"],
                ["settled", "Done"],
              ] as const
            ).map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingsRow>
        <div className="p-3">
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={prefs.appearance}
            aria-label="Companion design"
            onValueChange={(value) =>
              value && void save({ appearance: value as Preferences["appearance"] })
            }
            className="grid w-full grid-cols-3"
          >
            {appearances.map((appearance) => (
              <ToggleGroupItem
                key={appearance}
                value={appearance}
                aria-label={companionArt[appearance].label}
                disabled={!availableAppearances.has(appearance)}
                className="h-auto flex-col gap-1.5 rounded-lg border-border/60 py-3 data-[state=on]:border-primary data-[state=on]:bg-primary/5"
              >
                <Companion
                  appearance={appearance}
                  color={prefs.color}
                  className="size-12"
                  motion={false}
                />
                <span className="text-xs">{companionArt[appearance].label}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <SettingsRow title="Color" description={companionColors[prefs.color].label}>
          <ToggleGroup
            type="single"
            spacing={2}
            value={prefs.color}
            onValueChange={(value) => value && void save({ color: value as Preferences["color"] })}
            aria-label="Companion color"
            className="grid grid-cols-6 justify-items-center gap-y-2"
          >
            {colors.map((color) => (
              <ToggleGroupItem
                key={color}
                value={color}
                aria-label={companionColors[color].label}
                title={companionColors[color].label}
                disabled={!availableColors.has(color)}
                className="size-8 min-w-8 rounded-full p-0 data-[state=on]:bg-transparent data-[state=on]:ring-2 data-[state=on]:ring-[var(--swatch)] data-[state=on]:ring-offset-2 data-[state=on]:ring-offset-card"
                style={{ "--swatch": companionColors[color].accent } as React.CSSProperties}
              >
                <span className="size-5 rounded-full bg-[radial-gradient(circle_at_32%_28%,color-mix(in_oklab,var(--swatch)_55%,white),var(--swatch)_62%,color-mix(in_oklab,var(--swatch)_72%,black))] shadow-[inset_0_-1px_1px_rgb(0_0_0/0.18)]" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingsRow>
        {unavailable.length > 0 && (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            {`Update Tot's host to use ${unavailable.join(" and ")}.`}
          </p>
        )}
        <SettingsRow
          title={<label htmlFor="motion">Motion</label>}
          description={
            reducedMotion
              ? "Off while your system reduces motion."
              : "Gentle breathing, glances and blinks."
          }
          control={
            <Switch
              id="motion"
              checked={prefs.motion}
              onCheckedChange={(motion) => void save({ motion })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="Theme" bare>
        <ToggleGroup
          type="single"
          spacing={3}
          value={prefs.theme}
          onValueChange={(value) => value && void save({ theme: value as Theme })}
          aria-label="Theme"
          className="grid w-full grid-cols-3"
        >
          {themes.map(({ value, label, icon: Icon }) => (
            <ToggleGroupItem
              key={value}
              value={value}
              aria-label={label}
              className="tot-card tot-card-interactive h-auto flex-col items-stretch gap-0 overflow-hidden rounded-xl! p-0 hover:bg-card data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:ring-1 data-[state=on]:ring-primary"
            >
              <ThemePreview theme={value} />
              <span className="flex items-center gap-1.5 border-t px-3 py-2 text-ui-xs font-medium">
                <Icon className="size-3.5 text-muted-foreground" />
                {label}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingsSection>

      {saved.themeCss ? (
        <SettingsSection title="Custom style">
          <SettingsRow
            title="Tot restyled this interface"
            description="Ask Tot with /customize to change it. Undo or remove it here if something looks wrong."
            control={<CustomStyleControls />}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

/** The user's escape hatch: custom CSS can hide controls, so these never depend on Tot. */
function CustomStyleControls() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (action: "undo" | "reset") => {
    setBusy(true);
    setError(null);
    post("/api/ui-theme", { action })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "The style was not changed."),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => run("undo")}>
        Undo last change
      </Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => run("reset")}>
        Remove custom style
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** A miniature of the app in each theme: canvas, a message and the composer. System is split. */
function ThemePreview({ theme }: { theme: Theme }) {
  const pane = (dark: boolean) => (
    <span
      className={cn(
        "flex flex-1 flex-col justify-end gap-1.5 p-2.5",
        dark ? "bg-[#1c1c1c]" : "bg-[#fafafa]",
      )}
    >
      <span className={cn("h-1.5 w-3/5 rounded-full", dark ? "bg-white/25" : "bg-black/15")} />
      <span className={cn("ml-auto h-3 w-2/5 rounded-md", dark ? "bg-white/15" : "bg-black/10")} />
      <span
        className={cn(
          "h-4 rounded-md border",
          dark ? "border-white/15 bg-[#1b1b1b]" : "border-black/10 bg-[#fbfbfb]",
        )}
      />
    </span>
  );
  return (
    <span aria-hidden className="flex h-20 w-full">
      {theme === "system" ? (
        <>
          {pane(false)}
          {pane(true)}
        </>
      ) : (
        pane(theme === "dark")
      )}
    </span>
  );
}

function ProvidersPage({
  state,
  onError,
  refresh,
  onOpenApps,
}: {
  state: Meta;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
  onOpenApps: (instanceId: string) => void;
}) {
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
      </SettingsSection>
      <ProviderCoordinatorSettings status={state.coordinator} onError={onError} refresh={refresh} />
      <TotChatSettings onError={onError} refresh={refresh} />
      <ProviderSettings onError={onError} onOpenApps={onOpenApps} />
    </>
  );
}

function hapstackStatusText(update: HapstackInfo["update"]) {
  if (!update) return null;
  const checked = update.lastChecked ? ` · checked ${relativeTime(update.lastChecked)}` : "";
  if (update.status === "checking") return "Checking for updates…";
  if (update.status === "up_to_date") return `Up to date${checked}`;
  if (update.status === "check_failed") return `Couldn’t check for updates${checked}`;
  if (update.status === "incompatible")
    return `${update.availableVersion ?? "A newer version"} needs a newer Tot${checked}`;
  return "Not checked yet";
}

/** New requests use the active bundle; running work keeps the one it started with. */
function HapstackPage({
  hapstack,
  save,
  onError,
}: {
  hapstack?: HapstackInfo;
  save: SavePreferences;
  onError: (message: string) => void;
}) {
  const { prefs } = usePreferences();
  const [requesting, setRequesting] = useState(false);
  const update = hapstack?.update;
  const checking = requesting || update?.status === "checking";
  const status = hapstackStatusText(update);
  async function check() {
    setRequesting(true);
    try {
      await post("/api/hapstack/check", {});
    } catch (error) {
      onError(error instanceof Error ? error.message : "The update check could not start.");
    } finally {
      setRequesting(false);
    }
  }
  return (
    <SettingsSection title="Workflow bundle">
      <SettingsRow
        title={<label htmlFor="hapstack">Use Hapstack</label>}
        description="Supplies pinned workflow guidance to project workers. Ordinary chat does not run an engineering workflow."
        control={
          <Switch
            id="hapstack"
            checked={prefs.hapstack}
            onCheckedChange={(value) => void save({ hapstack: value })}
          />
        }
      />
      {hapstack?.version && (
        <HapstackPageSettingsRow sectionState={{ hapstack, update, status, checking, check }} />
      )}
      {hapstack?.usage && (
        <SettingsRow
          title="Worker guidance"
          description={
            hapstack.usage.workerCount > 0
              ? `Supplied to ${hapstack.usage.workerCount} project ${hapstack.usage.workerCount === 1 ? "worker" : "workers"}${hapstack.usage.lastVersion ? `; last supplied version ${hapstack.usage.lastVersion}` : ""}. This confirms delivery of guidance, not completion of every workflow step.`
              : "No accepted project worker has received Hapstack guidance yet."
          }
        />
      )}
    </SettingsSection>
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
        ? `Downloading v${state.version} · ${state.progress ?? 0}%`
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

function HapstackPageSettingsRow({
  sectionState,
}: {
  sectionState: {
    hapstack: Parameters<typeof HapstackPage>[0]["hapstack"];
    update: NonNullable<Parameters<typeof HapstackPage>[0]["hapstack"]>["update"];
    status: ReturnType<typeof hapstackStatusText>;
    checking: boolean;
    check: () => Promise<void>;
  };
}) {
  const { hapstack, update, status, checking, check } = sectionState;
  if (!hapstack) return null;
  return (
    <SettingsRow
      title={
        <span className="flex items-baseline gap-2">
          Version
          <span className="font-normal text-muted-foreground tabular-nums">
            {hapstack.version}
            {hapstack.commit && (
              <code className="ml-1.5 font-mono text-xs" title={hapstack.commit}>
                {hapstack.commit.slice(0, 7)}
              </code>
            )}
          </span>
        </span>
      }
      description={
        <>
          <span
            role="status"
            className={update?.status === "check_failed" ? "text-destructive" : undefined}
          >
            {status ?? (hapstack.source === "app-managed" ? "Updated by Tot" : "Bundled")}
          </span>
          {update?.status === "check_failed" && update.error && (
            <span className="block">{update.error}</span>
          )}
          {update?.automatic && (
            <span className="block">
              Checks every {Math.round(update.checkIntervalMs / 3600000) || 1} hours.
            </span>
          )}
        </>
      }
      control={
        update && (
          <Button size="sm" variant="outline" disabled={checking} onClick={() => void check()}>
            {checking && <Spinner data-icon="inline-start" />}
            {update.status === "check_failed" ? "Retry" : "Check now"}
          </Button>
        )
      }
    />
  );
}
