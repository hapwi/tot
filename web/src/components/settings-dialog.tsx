import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  CpuIcon,
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  LaptopIcon,
  LayoutGridIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  MoonIcon,
  NetworkIcon,
  PaletteIcon,
  PlugIcon,
  ScrollTextIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SunIcon,
  SunMoonIcon,
} from "lucide-react";

import { post, relativeTime, type HapstackInfo, type Preferences, type Theme } from "@/lib/api";
import { appearances, colors, companionArt, companionColors, devLook } from "@/lib/companion";
import { settingsSources, useSetting } from "@/lib/settings-data";
import { resolveCompanionChoices, type CompanionChoices } from "../../../src/shared/companion.ts";
import { cn } from "@/lib/utils";
import { useClientVersion } from "@/hooks/use-client-version";
import { updateStep, useDesktopUpdates } from "@/hooks/use-desktop-updates";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useHasActiveWork, useMeta } from "@/state/selectors";
import type { Meta } from "@/state/tot-store";
import { Companion } from "@/components/companion";
import { HostConnections } from "@/components/host-connections";
import { HostUpdateSettings } from "@/components/host-update-settings";
import { ConnectForm, IntegrationRows } from "@/components/integrations";
import { ModelPicker } from "@/components/model-picker";
import { usePreferences } from "@/components/preferences";
import { ProviderCoordinatorSettings } from "@/components/provider-coordinator-settings";
import { PushSettings } from "@/components/push-settings";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { TotChatSettings } from "@/components/tot-chat-settings";
import { AppsConnections } from "@/components/provider-plugins";
import { ProviderSettings } from "@/components/provider-settings";
import { BrowserLoginSettings } from "@/components/browser-login-settings";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type SettingsTab =
  | "instructions"
  | "tot"
  | "providers"
  | "apps"
  | "connection"
  | "workers"
  | "hapstack"
  | "browser"
  | "updates";

const settingsPages = [
  { tab: "instructions", label: "General", icon: SlidersHorizontalIcon },
  { tab: "tot", label: "Appearance", icon: PaletteIcon },
  { tab: "providers", label: "Providers", icon: CpuIcon },
  { tab: "apps", label: "Apps & connections", icon: LayoutGridIcon },
  { tab: "workers", label: "T3 Code", icon: PlugIcon },
  { tab: "hapstack", label: "Hapstack", icon: BlocksIcon },
  { tab: "connection", label: "Connections", icon: NetworkIcon },
  { tab: "browser", label: "Browser", icon: GlobeIcon },
  { tab: "updates", label: "Updates", icon: DownloadIcon },
] as const;

const settingsNavigationClass =
  "mx-4 mb-3 h-auto w-auto min-w-0 max-w-[calc(100%-2rem)] shrink-0 sm:w-full sm:max-w-none justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:mb-0 sm:flex-col sm:items-stretch sm:justify-start sm:gap-0.5 sm:overflow-visible sm:rounded-none sm:bg-transparent sm:px-3 [&>button]:shrink-0 sm:[&>button]:h-8 sm:[&>button]:w-full sm:[&>button]:flex-none sm:[&>button]:justify-start sm:[&>button]:gap-2.5 sm:[&>button]:px-2.5";

const themes: { value: Theme; label: string; icon: typeof SunIcon }[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: MonitorIcon },
];

const INSTRUCTIONS_MAX = 6000;
const DAY = 86_400_000;

type SettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
  onRoutines: () => void;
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

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  onError,
  refresh,
  onRoutines,
}: SettingsDialogProps) {
  const state = useMeta();
  const client = useClientVersion();
  const wide = useMediaQuery("(min-width: 640px)");
  const save = usePreferenceSaver(onError, refresh);
  const [appsProvider, setAppsProvider] = useState<string | null>(null);
  // Every page stays mounted while the dialog is open, so switching tabs never refetches or re-lays out.
  const page = (value: SettingsTab, children: ReactNode) => (
    <TabsContent
      value={value}
      forceMount
      className="min-h-0 min-w-0 flex-1 overflow-y-auto data-[state=inactive]:hidden"
    >
      <div className="flex flex-col gap-7 px-6 pt-1 pb-6 sm:px-8 sm:pt-6">{children}</div>
    </TabsContent>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(42rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[52rem]">
        <DialogDescription className="sr-only">
          Preferences, appearance, models, connections and updates.
        </DialogDescription>
        <Tabs
          orientation={wide ? "vertical" : "horizontal"}
          value={tab}
          onValueChange={(value) => onTabChange(value as SettingsTab)}
          className="min-h-0 flex-1 gap-0 sm:flex-row"
        >
          <nav className="flex min-w-0 max-w-full shrink-0 flex-col bg-muted/30 sm:w-52 sm:border-r">
            <DialogTitle className="px-6 pt-5 pb-3 text-base sm:px-5 sm:pt-6 sm:pb-4">
              Settings
            </DialogTitle>
            <TabsList className={settingsNavigationClass} aria-label="Settings pages">
              {settingsPages
                .filter((page) => !wide || page.tab !== "updates")
                .map(({ tab: value, label, icon: Icon }) => (
                  <TabsTrigger key={value} value={value}>
                    <Icon className="hidden sm:block" />
                    {label}
                  </TabsTrigger>
                ))}
            </TabsList>
            {/* Routines opens its own view, so it sits with the pages but outside the tab list. */}
            <div className="hidden px-3 pt-0.5 sm:block">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-full justify-start gap-2.5 px-2.5 font-medium text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground"
                onClick={onRoutines}
              >
                <CalendarClockIcon />
                Routines
              </Button>
            </div>
            {wide && (
              <TabsList className={settingsNavigationClass} aria-label="Updates">
                <TabsTrigger value="updates">
                  <DownloadIcon />
                  Updates
                </TabsTrigger>
              </TabsList>
            )}
            <div className="hidden px-3 pt-3 pb-4 sm:mt-auto sm:block">
              <VersionLine
                app={client.version}
                appLabel={client.label}
                host={state.service?.version ?? null}
              />
            </div>
          </nav>
          {page("instructions", <GeneralPage open={open} save={save} onRoutines={onRoutines} />)}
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
          {page("browser", <BrowserLoginSettings active={open && tab === "browser"} />)}
          {page("workers", <T3CodePage state={state} onError={onError} />)}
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
    <dl className="flex flex-col gap-0.5 px-2.5 text-[11px] leading-4 text-muted-foreground/70">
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

function GeneralPage({
  open,
  save,
  onRoutines,
}: {
  open: boolean;
  save: SavePreferences;
  onRoutines: () => void;
}) {
  const { prefs, saved } = usePreferences();
  return (
    <>
      <SettingsSection title="Conversation" icon={<MessageSquareTextIcon />}>
        <SettingsRow
          title={<label htmlFor="detailed-replies">Detailed replies</label>}
          description="More explanation and context."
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
          description="Short updates during longer work."
          control={
            <Switch
              id="progress-updates"
              checked={prefs.progressUpdates}
              onCheckedChange={(progressUpdates) => void save({ progressUpdates })}
            />
          }
        />
        <PushSettings />
      </SettingsSection>
      <InstructionsSection open={open} saved={saved.customInstructions} save={save} />
      <SettingsSection title="Automation" icon={<CalendarClockIcon />} className="sm:hidden">
        <SettingsRow
          title="Routines"
          description="Scheduled work Tot runs for you."
          control={
            <Button size="sm" variant="outline" onClick={onRoutines}>
              Open
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}

/** This app and the hosting computer update separately, so each keeps its own status and action. */
function UpdatesPage({ active, onError }: { active: boolean; onError: (message: string) => void }) {
  const machines = useSetting<{ host: { canManageDevices: boolean } }>(settingsSources.machines);
  return (
    <>
      <AppUpdateSection active={active} />
      <HostUpdateSettings
        active={active}
        manage={machines?.host.canManageDevices ?? false}
        onError={onError}
      />
      <SettingsSection title="Release channel" icon={<DownloadIcon />}>
        <SettingsRow title="Alpha" description="Tot only publishes alpha releases right now." />
      </SettingsSection>
    </>
  );
}

/** Installed-app version and update status; the header button owns the quick download/install path. */
function AppUpdateSection({ active }: { active: boolean }) {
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
      <SettingsSection title="This app" icon={<LaptopIcon />}>
        <SettingsRow
          title={
            <span className="inline-flex items-baseline gap-2">
              <span>Version</span>
              <code className="text-xs font-medium text-muted-foreground">
                {client.version ? `v${client.version}` : "unknown"}
              </code>
            </span>
          }
        />
      </SettingsSection>
    );
  const step = updateStep(state);
  const busy = state.phase === "checking" || step === "downloading";
  const checked = state.checkedAt
    ? ` · checked ${relativeTime(new Date(state.checkedAt).toISOString())}`
    : "";
  const status =
    error ??
    (state.phase === "checking"
      ? "Checking for updates…"
      : step === "downloading"
        ? `Downloading v${state.version} · ${state.progress ?? 0}%`
        : step === "install"
          ? `v${state.version} is downloaded and ready to install.`
          : step
            ? `Outdated · v${state.version} is available.`
            : state.phase === "current"
              ? `Up to date${checked}`
              : state.phase === "error"
                ? (state.error ?? "The update check failed.")
                : "Not checked yet.");
  const actionLabel = {
    download: "Download",
    release: "Open download",
    install: "Install and restart",
    downloading: "Downloading…",
    check: state.phase === "error" ? "Try again" : "Check for updates",
  }[step ?? "check"];
  return (
    <SettingsSection title="This app" icon={<LaptopIcon />}>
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
          <span className={cn(state.phase === "error" && !step && "text-destructive")}>
            {status}
          </span>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => step !== "downloading" && void run(step ?? "check")}
          >
            {actionLabel}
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
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) setText(saved);
    wasOpen.current = open;
  }, [open, saved]);
  async function commit() {
    if (text === saved) return;
    setStatus("saving");
    await save({ customInstructions: text });
    setStatus("saved");
  }
  return (
    <SettingsSection
      title="Instructions"
      icon={<ScrollTextIcon />}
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
  useEffect(() => setName(saved.nickname), [saved.nickname]);
  const nameValid = validName(name.trim());
  function commitName() {
    const next = name.trim();
    if (!validName(next)) return setName(saved.nickname);
    setName(next);
    if (next !== saved.nickname) void save({ nickname: next });
  }
  // A host that cannot save a choice keeps its button, disabled, with one plain explanation.
  const unavailable = [
    ...appearances
      .filter((appearance) => !choices.appearances.includes(appearance))
      .map((appearance) => companionArt[appearance].label),
    ...(colors.some((color) => !choices.colors.includes(color)) ? ["more colors"] : []),
  ];
  return (
    <>
      <div className="flex items-center gap-4 rounded-xl border border-border/60 bg-card/40 px-5 py-4">
        <Companion
          className="size-16"
          color={prefs.color}
          shadow
          label={`Preview of ${name || "Tot"}`}
        />
        <div className="flex min-w-0 flex-col gap-1">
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
            className="h-9 w-56 text-base font-semibold"
          />
          {devLook && (
            <p className="text-xs text-muted-foreground">
              This development build appears as {devLook.nickname} in yellow. Your choices here
              still save and show in the preview.
            </p>
          )}
        </div>
      </div>

      <SettingsSection title="Companion" icon={<SparklesIcon />}>
        <div className="p-3">
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={prefs.appearance}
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
                disabled={!choices.appearances.includes(appearance)}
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
                disabled={!choices.colors.includes(color)}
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

      <SettingsSection title="Theme" icon={<SunMoonIcon />}>
        <SettingsRow
          title="Mode"
          control={
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={prefs.theme}
              onValueChange={(value) => value && void save({ theme: value as Theme })}
            >
              {themes.map(({ value, label, icon: Icon }) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  className="gap-1.5 px-2.5 data-[state=on]:bg-muted"
                >
                  <Icon data-icon="inline-start" />
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
      </SettingsSection>
    </>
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
      <SettingsSection title="Model" icon={<CpuIcon />}>
        <SettingsRow
          title={<label htmlFor="settings-model">Lead model</label>}
          description={activeWork ? "Locked while work is running." : "Leads new requests."}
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

function T3CodePage({ state, onError }: { state: Meta; onError: (message: string) => void }) {
  const projects = state.discovery?.projects ?? [];
  return (
    <>
      <T3Connection state={state} onError={onError} />
      <SettingsSection title="Coding agents" icon={<BotIcon />}>
        <IntegrationRows state={state} />
      </SettingsSection>
      <SettingsSection title="Projects" icon={<FolderIcon />}>
        {projects.length === 0 ? (
          <SettingsRow title="No projects yet" description="Add projects in T3 Code." />
        ) : (
          <Collapsible>
            <SettingsRow
              title={`${projects.length} ${projects.length === 1 ? "project" : "projects"}`}
              description="Managed in T3 Code."
              control={
                <CollapsibleTrigger asChild>
                  <Button size="sm" variant="outline" className="group">
                    Show
                    <ChevronDownIcon
                      data-icon="inline-end"
                      className="transition-transform group-data-[state=open]:rotate-180"
                    />
                  </Button>
                </CollapsibleTrigger>
              }
            >
              <CollapsibleContent>
                <ul className="flex flex-col gap-1.5 text-sm">
                  {projects.map((project) => (
                    <li
                      key={project.id}
                      className="flex min-w-0 items-baseline justify-between gap-3"
                    >
                      <span className="truncate">{project.title}</span>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {project.workspaceRoot}
                      </span>
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </SettingsRow>
          </Collapsible>
        )}
      </SettingsSection>
    </>
  );
}

/**
 * The host's one T3 connection. T3 issues MCP clients a fixed-lifetime token without refresh, so
 * the expiry is mentioned only when it is close, never as routine status.
 */
function T3Connection({ state, onError }: { state: Meta; onError: (message: string) => void }) {
  const c = state.connection;
  const now = Date.now();
  const expired = c ? c.expiresAt <= now : false;
  const daysLeft = c ? Math.ceil((c.expiresAt - now) / DAY) : 0;
  const expiringSoon = c && !expired && daysLeft <= 5;
  const healthy = c && !expired && !state.connectionError;
  const form = <ConnectForm state={state} onError={onError} />;
  return (
    <SettingsSection title="T3 Code" icon={<PlugIcon />}>
      <SettingsRow
        title={c ? (c.label ?? "T3 Code") : "Not connected"}
        description={
          c ? (
            <>
              {[c.endpoint, c.version && `v${c.version}`].filter(Boolean).join(" · ")}
              {(expired || expiringSoon) && (
                <span className="block text-destructive">
                  {expired
                    ? "Approval expired. Reconnect to keep working."
                    : `Approval expires in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}.`}
                </span>
              )}
              {state.connectionError && (
                <span className="block text-destructive">{state.connectionError}</span>
              )}
            </>
          ) : (
            "Connect T3 Code so Tot can work in your projects."
          )
        }
        control={
          c && (
            <span
              className={cn(
                "flex items-center gap-1.5 text-xs",
                healthy ? "text-muted-foreground" : "text-destructive",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  healthy ? "bg-emerald-500" : "bg-destructive",
                )}
              />
              {expired ? "Expired" : healthy ? "Connected" : "Error"}
            </span>
          )
        }
      >
        {(!c || expired) && form}
      </SettingsRow>
      {c && !expired && (
        <Collapsible defaultOpen={Boolean(expiringSoon)}>
          <SettingsRow
            title={expiringSoon ? "Reconnect" : "Change connection"}
            description="Approve again in T3 Code or use another address."
            control={
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="outline" className="group">
                  {expiringSoon ? "Reconnect" : "Change"}
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className="transition-transform group-data-[state=open]:rotate-180"
                  />
                </Button>
              </CollapsibleTrigger>
            }
          >
            <CollapsibleContent>{form}</CollapsibleContent>
          </SettingsRow>
        </Collapsible>
      )}
    </SettingsSection>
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
    <SettingsSection title="Hapstack" icon={<BlocksIcon />}>
      <SettingsRow
        title={<label htmlFor="hapstack">Use Hapstack</label>}
        description="Engineering workflows for new requests, kept up to date by Tot."
        control={
          <Switch
            id="hapstack"
            checked={prefs.hapstack}
            onCheckedChange={(value) => void save({ hapstack: value })}
          />
        }
      />
      {hapstack?.version && (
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
      )}
    </SettingsSection>
  );
}
