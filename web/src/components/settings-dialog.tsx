import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { HostConnections } from "@/components/host-connections";
import { PushSettings } from "@/components/push-settings";
import { TotChatSettings } from "@/components/tot-chat-settings";
import { ProviderCoordinatorSettings } from "@/components/provider-coordinator-settings";
import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import { post, relativeTime, type HapstackInfo, type Preferences, type Theme } from "@/lib/api";
import { useHasActiveWork, useMeta } from "@/state/selectors";
import type { Meta } from "@/state/tot-store";
import { appearances, colors, companionArt, companionColors } from "@/lib/companion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Companion } from "@/components/companion";
import { ConnectForm, IntegrationList } from "@/components/integrations";
import { ModelPicker } from "@/components/model-picker";
import { usePreferences } from "@/components/preferences";

export type SettingsTab = "tot" | "instructions" | "model" | "connection" | "workers";

const themes: { value: Theme; label: string; icon: typeof SunIcon }[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: MonitorIcon },
];

type SettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
};

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  onError,
  refresh,
}: SettingsDialogProps) {
  const state = useMeta();
  const wide = useMediaQuery("(min-width: 640px)");
  const activeWork = useHasActiveWork();
  const { saved, setPreview } = usePreferences();
  // The draft is captured when the dialog opens, so later saved-state refreshes
  // never overwrite choices the user has not saved yet.
  const [draft, setDraft] = useState<Preferences>(saved);
  const [saving, setSaving] = useState(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) setDraft(saved);
    if (!open && wasOpen.current) setPreview(null);
    wasOpen.current = open;
  }, [open, saved, setPreview]);

  function change(next: Partial<Preferences>) {
    const value = { ...draft, ...next };
    setDraft(value);
    setPreview(value);
  }

  const appearanceKeys = [
    "hapstack",
    "appearance",
    "color",
    "nickname",
    "motion",
    "theme",
  ] as const;
  const dirty = appearanceKeys.some((key) => draft[key] !== saved[key]);
  const nameValid =
    draft.nickname === draft.nickname.trim() &&
    draft.nickname.length >= 1 &&
    draft.nickname.length <= 32 &&
    ![...draft.nickname].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
    });

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!nameValid) return;
    setSaving(true);
    try {
      // Instructions save separately, so always send the latest saved text rather than the draft's copy.
      await post("/api/preferences", {
        ...draft,
        nickname: draft.nickname,
        customInstructions: saved.customInstructions,
        detailedReplies: saved.detailedReplies,
        progressUpdates: saved.progressUpdates,
        favoriteModels: saved.favoriteModels,
      });
      await refresh();
      setPreview(null);
      setDraft((d) => ({ ...d, nickname: d.nickname.trim() }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Preferences were not saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription className="sr-only">
            Preferences, appearance, models and connected devices.
          </DialogDescription>
        </DialogHeader>
        <Tabs
          orientation={wide ? "vertical" : "horizontal"}
          value={tab}
          onValueChange={(v) => onTabChange(v as SettingsTab)}
          className="min-h-0 flex-1 gap-0 sm:flex-row"
        >
          <TabsList className="mx-4 mb-3 h-auto shrink-0 justify-start overflow-x-auto sm:mx-0 sm:mb-0 sm:w-36 sm:flex-col sm:items-stretch sm:justify-start sm:rounded-none sm:border-r sm:bg-transparent sm:px-3 sm:py-2 [&>button]:shrink-0 sm:[&>button]:flex-none sm:[&>button]:justify-start">
            <TabsTrigger value="instructions">General</TabsTrigger>
            <TabsTrigger value="tot">Appearance</TabsTrigger>
            <TabsTrigger value="model">Model</TabsTrigger>
            <TabsTrigger value="connection">Connections</TabsTrigger>
            <TabsTrigger value="workers">T3 Code</TabsTrigger>
          </TabsList>
          <TabsContent value="tot" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PreferencesForm
              draft={draft}
              change={change}
              save={save}
              nameValid={nameValid}
              hapstack={state.hapstack}
              onError={onError}
            />
            <DialogFooter className="m-0 items-center border-t px-6 py-3 sm:justify-between">
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {dirty ? "Previewing unsaved changes." : "All changes saved."}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!dirty || saving}
                  onClick={() => change(saved)}
                >
                  Discard
                </Button>
                <Button
                  type="submit"
                  form="preferences-form"
                  disabled={!dirty || saving || !nameValid}
                >
                  {saving && <Spinner data-icon="inline-start" />}
                  Save
                </Button>
              </div>
            </DialogFooter>
          </TabsContent>
          <TabsContent value="instructions" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <InstructionsForm
              open={open}
              name={saved.nickname}
              onError={onError}
              refresh={refresh}
            />
          </TabsContent>
          <TabsContent value="model" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="settings-model">Lead model</FieldLabel>
                <ModelPicker
                  id="settings-model"
                  onError={onError}
                  onChanged={() => void refresh()}
                  size="default"
                  className="w-full"
                  locked={activeWork ? "Finish or reconcile the current work first." : null}
                />
                <FieldDescription>
                  {activeWork
                    ? "Finish or reconcile the current work before changing the model."
                    : "Used for new requests."}
                </FieldDescription>
              </Field>
              <ProviderCoordinatorSettings
                status={state.coordinator}
                onError={onError}
                refresh={refresh}
              />
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
                    Advanced chat setup
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-3">
                  <TotChatSettings onError={onError} refresh={refresh} />
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
          </TabsContent>
          <TabsContent
            value="connection"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5"
          >
            <HostConnections onError={onError} />
          </TabsContent>
          <TabsContent value="workers" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5">
            <FieldGroup>
              <FieldSet>
                <FieldLegend variant="label">T3 Code</FieldLegend>
                <FieldDescription>
                  Connect your regular T3 Code instance so Tot can work in your projects. All
                  devices use this host’s connection.
                </FieldDescription>
              </FieldSet>
              <ConnectionSummary state={state} />
              <ConnectForm state={state} onError={onError} />
              <Separator />
              <FieldSet>
                <FieldLegend variant="label">Integrations</FieldLegend>
                <FieldDescription>Available on your connected T3 Code instance.</FieldDescription>
                <IntegrationList state={state} />
              </FieldSet>
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
                    Projects ({state.discovery?.projects.length ?? 0})
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-3">
                  <FieldSet>
                    <FieldLegend variant="label">Projects</FieldLegend>
                    <FieldDescription>Manage these projects in T3 Code.</FieldDescription>
                    <ul className="flex flex-col gap-1 text-sm">
                      {(state.discovery?.projects ?? []).map((project) => (
                        <li
                          key={project.id}
                          className="flex min-w-0 items-baseline justify-between gap-3 rounded-md px-1 py-0.5"
                        >
                          <span className="truncate font-medium">{project.title}</span>
                          <span className="truncate font-mono text-xs text-muted-foreground">
                            {project.workspaceRoot}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </FieldSet>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function ConnectionSummary({ state }: { state: Meta }) {
  const c = state.connection;
  if (!c)
    return (
      <Alert>
        <AlertDescription>Connect T3 Code to work in your projects.</AlertDescription>
      </Alert>
    );
  const expired = c.expiresAt < Date.now();
  return (
    <Alert variant={expired ? "destructive" : "default"}>
      <AlertDescription>
        {expired
          ? "Authorization expired. Reconnect below."
          : `Connected to ${c.label ?? c.endpoint}`}
        {state.connectionError && <span className="block">{state.connectionError}</span>}
      </AlertDescription>
    </Alert>
  );
}

type PreferencesFormProps = {
  draft: Preferences;
  change: (next: Partial<Preferences>) => void;
  save: (event: React.FormEvent) => Promise<void>;
  nameValid: boolean;
};

function PreferencesForm({
  draft,
  change,
  save,
  nameValid,
  hapstack,
  onError,
}: PreferencesFormProps & { hapstack?: HapstackInfo; onError: (message: string) => void }) {
  const { reducedMotion, saved } = usePreferences();
  return (
    <form id="preferences-form" onSubmit={save} className="min-h-0 overflow-y-auto px-6 py-5">
      <FieldGroup className="gap-6">
        <div className="flex items-center gap-4 rounded-2xl border bg-gradient-to-b from-card to-muted/40 p-4">
          <Companion className="size-20" shadow label={`Preview of ${draft.nickname || "Tot"}`} />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold tracking-tight">
              {draft.nickname || "Tot"}
            </p>
            <p className="text-sm text-muted-foreground">
              {companionArt[draft.appearance].label} in{" "}
              {companionColors[draft.color].label.toLowerCase()}
              {draft.motion && !reducedMotion ? ", hopping now and then" : ", holding still"}
            </p>
          </div>
        </div>

        <FieldSet>
          <FieldLegend variant="label">Appearance</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={draft.appearance}
            onValueChange={(value) =>
              value && change({ appearance: value as Preferences["appearance"] })
            }
            className="grid w-full grid-cols-3"
          >
            {appearances.map((appearance) => (
              <ToggleGroupItem
                key={appearance}
                value={appearance}
                aria-label={companionArt[appearance].label}
                className="h-auto flex-col gap-1.5 rounded-xl py-3 data-[state=on]:border-primary data-[state=on]:bg-primary/5"
              >
                <Companion appearance={appearance} className="size-14" motion={false} />
                <span className="text-xs">{companionArt[appearance].label}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Color</FieldLegend>
          <ToggleGroup
            type="single"
            spacing={2}
            value={draft.color}
            onValueChange={(value) => value && change({ color: value as Preferences["color"] })}
            className="justify-start"
          >
            {colors.map((color) => (
              <ToggleGroupItem
                key={color}
                value={color}
                aria-label={companionColors[color].label}
                title={companionColors[color].label}
                className="size-9 min-w-9 rounded-full p-0 data-[state=on]:bg-transparent data-[state=on]:ring-2 data-[state=on]:ring-offset-2 data-[state=on]:ring-[var(--swatch)]"
                style={{ "--swatch": companionColors[color].hex } as React.CSSProperties}
              >
                <span className="size-6 rounded-full bg-[var(--swatch)] shadow-inner" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Theme</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={draft.theme}
            onValueChange={(value) => value && change({ theme: value as Theme })}
            className="grid w-full grid-cols-3"
          >
            {themes.map(({ value, label, icon: Icon }) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className="rounded-lg data-[state=on]:border-primary data-[state=on]:bg-primary/5"
              >
                <Icon data-icon="inline-start" />
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <Field data-invalid={!nameValid || undefined}>
          <FieldLabel htmlFor="nickname">Bot name</FieldLabel>
          <FieldDescription>
            What your assistant calls itself. Use 1–32 characters.
          </FieldDescription>
          <Input
            id="nickname"
            maxLength={32}
            value={draft.nickname}
            aria-invalid={!nameValid || undefined}
            onChange={(e) => change({ nickname: e.target.value })}
          />
          {!nameValid && <FieldDescription>Use a name of 1 to 32 characters.</FieldDescription>}
        </Field>

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="motion">Gentle motion</FieldLabel>
            <FieldDescription>
              {reducedMotion
                ? "Your system has reduced motion turned on, so the companion stays still everywhere. This setting applies when that is off."
                : "An occasional hop and glance. While work runs, it gathers into drifting dots."}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="motion"
            checked={draft.motion}
            onCheckedChange={(motion) => change({ motion })}
          />
        </Field>

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="hapstack">Use Hapstack</FieldLabel>
            <FieldDescription>
              Engineering workflows kept up to date by Tot, for future requests. No global install.
            </FieldDescription>
          </FieldContent>
          <Switch
            id="hapstack"
            checked={draft.hapstack}
            onCheckedChange={(hapstack) => change({ hapstack })}
          />
        </Field>
        {saved.hapstack !== draft.hapstack && (
          <p className="-mt-3 text-xs text-muted-foreground">Takes effect after you save.</p>
        )}
        {hapstack?.version && <HapstackStatus hapstack={hapstack} onError={onError} />}
      </FieldGroup>
    </form>
  );
}

function hapstackStatusText(update: HapstackInfo["update"], checked: string) {
  if (!update) return null;
  if (update.status === "checking") return "Checking for updates…";
  if (update.status === "up_to_date") return `Up to date${checked}`;
  if (update.status === "check_failed") return `Couldn’t check for updates${checked}`;
  if (update.status === "incompatible")
    return `${update.availableVersion ?? "A newer version"} is available but isn’t compatible with this Tot yet${checked}`;
  return "Not checked yet";
}

function HapstackIdentity({ hapstack }: { hapstack: HapstackInfo }) {
  const managed = hapstack.source === "app-managed" ? "Updated by Tot" : "Bundled";
  return (
    <span className="text-muted-foreground">
      {hapstack.commit && (
        <>
          {" "}
          ·{" "}
          <code className="font-mono" title={hapstack.commit}>
            {hapstack.commit.slice(0, 7)}
          </code>
        </>
      )}
      {hapstack.source && <> · {managed}</>}
    </span>
  );
}

/** Active bundle and its automatic update check. New requests use the active version; running work keeps its own. */
function HapstackStatus({
  hapstack,
  onError,
}: {
  hapstack: HapstackInfo;
  onError: (message: string) => void;
}) {
  const [requesting, setRequesting] = useState(false);
  const update = hapstack.update;
  const checking = requesting || update?.status === "checking";
  const checked = update?.lastChecked ? ` · checked ${relativeTime(update.lastChecked)}` : "";
  const status = hapstackStatusText(update, checked);
  async function check() {
    setRequesting(true);
    try {
      await post("/api/hapstack/check", {});
    } catch (e) {
      onError(e instanceof Error ? e.message : "The update check could not start.");
    } finally {
      setRequesting(false);
    }
  }
  return (
    <div className="-mt-3 flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">Hapstack {hapstack.version}</span>
          <HapstackIdentity hapstack={hapstack} />
        </span>
        {update && (
          <Button type="button" variant="ghost" size="xs" disabled={checking} onClick={check}>
            {checking && <Spinner data-icon="inline-start" />}
            {update.status === "check_failed" ? "Retry" : "Check now"}
          </Button>
        )}
      </div>
      {status && (
        <p
          role="status"
          className={
            update?.status === "check_failed" ? "text-destructive" : "text-muted-foreground"
          }
        >
          {status}
        </p>
      )}
      {update?.status === "check_failed" && update.error && (
        <p className="break-words text-muted-foreground">{update.error}</p>
      )}
      {update?.automatic && (
        <p className="text-muted-foreground">
          Checks automatically every {Math.round(update.checkIntervalMs / 3600000) || 1} hours. New
          requests use the active version; running work keeps the one it started with.
        </p>
      )}
    </div>
  );
}

const INSTRUCTIONS_MAX = 6000;

/** Standing guidance saved on its own, so it never carries an unsaved Companion preview with it. */
function InstructionsForm({
  open,
  name,
  onError,
  refresh,
}: {
  open: boolean;
  name: string;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const { saved } = usePreferences();
  const [text, setText] = useState(saved.customInstructions);
  const [detailedReplies, setDetailedReplies] = useState(saved.detailedReplies);
  const [progressUpdates, setProgressUpdates] = useState(saved.progressUpdates);
  const [saving, setSaving] = useState(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setText(saved.customInstructions);
      setDetailedReplies(saved.detailedReplies);
      setProgressUpdates(saved.progressUpdates);
    }
    wasOpen.current = open;
  }, [open, saved.customInstructions, saved.detailedReplies, saved.progressUpdates]);

  const dirty =
    text !== saved.customInstructions ||
    detailedReplies !== saved.detailedReplies ||
    progressUpdates !== saved.progressUpdates;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await post("/api/preferences", {
        ...saved,
        customInstructions: text,
        detailedReplies,
        progressUpdates,
      });
      await refresh();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Instructions were not saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        <FieldGroup>
          <FieldDescription>
            {name}'s role is built in. These preferences tailor your conversations from the next
            request.
          </FieldDescription>
          <PushSettings />
          <Separator />
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="detailed-replies">Detailed replies</FieldLabel>
              <FieldDescription>
                More explanation and context. Off keeps replies brief.
              </FieldDescription>
            </FieldContent>
            <Switch
              id="detailed-replies"
              checked={detailedReplies}
              onCheckedChange={setDetailedReplies}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="progress-updates">Progress updates</FieldLabel>
              <FieldDescription>
                Brief updates during longer work. Blockers and results always come through.
              </FieldDescription>
            </FieldContent>
            <Switch
              id="progress-updates"
              checked={progressUpdates}
              onCheckedChange={setProgressUpdates}
            />
          </Field>
          <Separator />
          <Field>
            <FieldLabel htmlFor="custom-instructions">
              Additional guidance{" "}
              <span className="font-normal text-muted-foreground">(optional)</span>
            </FieldLabel>
            <Textarea
              id="custom-instructions"
              value={text}
              maxLength={INSTRUCTIONS_MAX}
              onChange={(e) => setText(e.target.value)}
              placeholder="For example: prefer small PRs, or explain unfamiliar terms."
              className="min-h-28 resize-y"
            />
            <FieldDescription>
              Your preferences supplement {name}'s role and preserve repository rules and approval
              requirements.
            </FieldDescription>
          </Field>
        </FieldGroup>
      </div>
      <DialogFooter className="m-0 items-center border-t px-6 py-3 sm:justify-between">
        <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {dirty ? "Unsaved changes · " : ""}
          {text.length}/{INSTRUCTIONS_MAX}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={!dirty || saving}
            onClick={() => {
              setText(saved.customInstructions);
              setDetailedReplies(saved.detailedReplies);
              setProgressUpdates(saved.progressUpdates);
            }}
          >
            Discard
          </Button>
          <Button type="submit" disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Save
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
