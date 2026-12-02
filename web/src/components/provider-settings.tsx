import { ChoicePicker } from "@/components/choice-picker";
import { useEffect, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  DownloadIcon,
  LayoutGridIcon,
  PlusIcon,
  RefreshCwIcon,
} from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { AntigravitySetup } from "@/components/antigravity-setup";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSectionHeader,
} from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { relativeTime } from "@/lib/api";
import { providerLabel } from "@/lib/provider-label";
import {
  changeProviders,
  checkProviders,
  refreshProviders,
  startUpdate,
  startUpdates,
  updatable,
  updateAllLabel,
  useProviders,
  type ReadyView,
} from "@/lib/provider-store";
import { currentMachine, machineEpoch } from "@/lib/machines";
import { cn } from "@/lib/utils";
import {
  outdated,
  providerGroups,
  updateActive,
  updateCandidate,
  updateProgress,
  versionLabel,
  type ProviderRow,
} from "../../../src/shared/provider-maintenance.ts";

type Report = (message: string) => void;
const fail = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

function Fields({ row, report, local }: { row: ProviderRow; report: Report; local: boolean }) {
  const config = row.config;
  const initial = {
    displayName: row.name === row.instanceId ? "" : row.name,
    binaryPath: config?.binaryPath ?? "",
    homePath: config?.homePath ?? "",
    launchArgs: config?.launchArgs ?? "",
  };
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const changed = Object.entries(draft).filter(
    ([key, value]) => value !== initial[key as keyof typeof initial],
  );
  async function save() {
    setBusy(true);
    try {
      await changeProviders("settings", {
        instanceId: row.instanceId,
        ...Object.fromEntries(changed),
      });
    } catch (error) {
      report(fail(error, "The provider settings were not saved."));
    } finally {
      setBusy(false);
    }
  }
  const field = (key: keyof typeof draft, label: string, placeholder: string, path = false) => (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground" key={key}>
      {label}
      <Input
        value={draft[key]}
        placeholder={placeholder}
        disabled={busy || (path && !local)}
        spellCheck={false}
        autoComplete="off"
        className="h-8 text-sm"
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("displayName", "Name", row.driver)}
        {field("binaryPath", "Binary path", providerLabel(row.driver).toLowerCase(), true)}
        {field("homePath", "Home or config directory", "Default", true)}
        {field("launchArgs", "Launch arguments", "None", true)}
      </div>
      {(row.managedBy !== null ||
        !config ||
        !local ||
        (config && (config.customModels > 0 || config.environment.length > 0))) && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {row.managedBy !== null && (
            <p>
              This host runs an older Tot that still syncs this provider from T3 Code. Update the
              host’s Tot if a change is not saved.
            </p>
          )}
          {!config && <p>Built in. Saving creates this provider’s settings on the host.</p>}
          {!local && <p>Paths change only from Tot on the host computer.</p>}
          {config && (config.customModels > 0 || config.environment.length > 0) && (
            <p>
              {[
                config.customModels > 0 &&
                  `${config.customModels} custom ${config.customModels === 1 ? "model" : "models"}`,
                config.environment.length > 0 && `environment ${config.environment.join(", ")}`,
              ]
                .filter(Boolean)
                .join(" · ")}{" "}
              stay unchanged.
            </p>
          )}
        </div>
      )}
      <div>
        <Button size="sm" disabled={busy || changed.length === 0} onClick={() => void save()}>
          {busy && <Spinner data-icon="inline-start" />}
          Save changes
        </Button>
      </div>
    </div>
  );
}

function statusOf(row: ProviderRow): { label: string; tone: string } {
  if (!row.installed) return { label: "Not installed", tone: "text-muted-foreground" };
  if (row.auth === "unauthenticated")
    return { label: "Sign in needed", tone: "text-(--tot-waiting)" };
  if (row.status === "error") return { label: "Unavailable", tone: "text-destructive" };
  if (row.auth === "unknown")
    return { label: row.driver === "antigravity" ? "Sign-in checked on use" : "Sign-in unverified", tone: "text-muted-foreground" };
  if (row.status === "warning") return { label: "Needs attention", tone: "text-(--tot-waiting)" };
  return { label: "Ready", tone: "text-(--tot-settled)" };
}

/** Where one enabled provider's update stands, as the row and its action show it. */
function useUpdateState(row: ProviderRow) {
  const { requested, outcomes } = useProviders();
  const starting = requested.some((request) => request.instanceId === row.instanceId);
  const running = updateActive(row) || starting;
  return { starting, running, outcome: outcomes[row.instanceId]?.outcome };
}

function UpdateAction({
  row,
  running,
  onUpdate,
}: {
  row: ProviderRow;
  running: boolean;
  onUpdate: () => void;
}) {
  if (!(updateCandidate(row) || running)) return null;
  const version = row.targetVersion ?? row.latestVersion;
  return (
    <Button
      size="xs"
      className="rounded-full"
      disabled={running}
      onClick={onUpdate}
      title={version ? `Install ${versionLabel(version)} on the Tot host` : undefined}
    >
      {running ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
      {running
        ? "Updating"
        : row.update?.status === "failed"
          ? "Retry"
          : row.targetVersion
            ? `Use ${versionLabel(row.targetVersion)}`
            : "Update"}
      {!running && !row.targetVersion && row.update?.status !== "failed" && version && (
        <span className="hidden sm:inline">to {versionLabel(version)}</span>
      )}
    </Button>
  );
}

function ProviderNotes({
  row,
  running,
  starting,
  outcome,
  error,
}: {
  row: ProviderRow;
  running: boolean;
  starting: boolean;
  outcome: string | undefined;
  error: string | null;
}) {
  const state = row.update;
  const result =
    !running && state && (state.status === "failed" || state.status === "unchanged") ? state : null;
  const notes = [
    row.driver !== "antigravity" && row.installed && row.auth === "unauthenticated" && (
      <p key="sign-in" className="text-(--tot-waiting)">
        Sign in with {row.name}’s own CLI on the Tot host, then refresh.
      </p>
    ),
    row.message && row.status !== "ready" && (
      <p key="message">{row.message.replace("T3 Code settings", "Tot settings")}</p>
    ),
    outdated(row) && !running && (!row.canUpdate || row.incompatible) && (
      <p key="manual">
        {versionLabel(row.latestVersion!)} is available.{" "}
        {row.incompatible
          ? "It is not compatible with this Tot Chat build yet."
          : (row.versionMessage ?? "Update it with the app or tool that installed it.")}
      </p>
    ),
    running && (
      <p key="running" className="flex items-center gap-1.5 text-foreground">
        <Spinner className="size-3" />
        {starting && !updateActive(row) ? "Starting the update" : updateProgress(row)}
      </p>
    ),
    result && (
      <div key="result" className={cn(result.status === "failed" && "text-destructive")}>
        {result.message}
        {result.output && (
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer">Installer output</summary>
            <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted p-2 text-ui-2xs whitespace-pre-wrap">
              {result.output}
            </pre>
          </details>
        )}
      </div>
    ),
    !running && outcome === "succeeded" && (
      <p key="updated" className="flex items-center gap-1.5">
        <CheckIcon className="size-3 text-(--tot-settled)" />
        Updated. New sessions use {row.version ? versionLabel(row.version) : "the new version"}.
      </p>
    ),
    error && (
      <p key="error" className="text-destructive">
        {error}
      </p>
    ),
  ].filter(Boolean);
  if (notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 pr-4 pb-3 pl-[3.75rem] text-xs leading-relaxed text-muted-foreground">
      {notes}
    </div>
  );
}

function Toggle({
  row,
  disabled,
  report,
}: {
  row: ProviderRow;
  disabled: boolean;
  report: Report;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Switch
      aria-label={`${row.enabled ? "Disable" : "Enable"} ${row.name}`}
      title={row.inUse ? "The Tot Chat conversation uses this provider" : undefined}
      checked={row.enabled}
      disabled={busy || disabled || row.inUse}
      onCheckedChange={(enabled) => {
        setBusy(true);
        changeProviders("settings", { instanceId: row.instanceId, enabled })
          .catch((error) => report(fail(error, "The provider change was not applied.")))
          .finally(() => setBusy(false));
      }}
    />
  );
}

function EnabledProvider({
  row,
  report,
  local,
  onOpenApps,
}: {
  row: ProviderRow;
  report: Report;
  local: boolean;
  onOpenApps: (instanceId: string) => void;
}) {
  const { starting, running, outcome } = useUpdateState(row);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const status = statusOf(row);
  const removable = local && !row.inUse && row.instanceId !== row.driver && row.config !== null;
  async function update() {
    setError(null);
    try {
      await startUpdate(row);
    } catch (cause) {
      setError(fail(cause, "The update could not start."));
    }
  }
  async function remove() {
    setRemoving(true);
    try {
      await changeProviders("remove", { instanceId: row.instanceId });
    } catch (cause) {
      report(fail(cause, "The provider was not removed."));
    } finally {
      setRemoving(false);
      setConfirming(false);
    }
  }
  return (
    <Collapsible asChild>
      <li className="group/provider min-w-0">
        <div className="flex min-w-0 items-center gap-3 px-4 py-3">
          <span className="tot-card-tile size-8 [&_svg]:size-4">
            <ProviderIcon driverKind={row.driver} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="flex min-w-0 items-baseline gap-2 text-sm leading-5 font-medium">
              <span className="min-w-[3rem] truncate" title={row.name}>
                {row.name}
              </span>
              {row.version && (
                <span className="truncate text-xs font-normal text-muted-foreground tabular-nums">
                  {versionLabel(row.version)}
                </span>
              )}
              {row.inUse && (
                <span className="shrink-0 rounded-full bg-muted px-1.5 text-ui-2xs leading-4 font-medium text-muted-foreground">
                  In use
                </span>
              )}
            </p>
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn("tot-status-chip", status.tone)}>{status.label}</span>
              {row.installed && row.auth === "authenticated" && row.authLabel && (
                <span className="truncate" title={row.authLabel}>
                  · {row.authLabel}
                </span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <UpdateAction row={row} running={running} onUpdate={() => void update()} />
            <CollapsibleTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                className="group/trigger text-muted-foreground"
                aria-label={`${row.name} settings`}
              >
                <ChevronDownIcon className="transition-transform group-data-[state=open]/trigger:rotate-180" />
              </Button>
            </CollapsibleTrigger>
            <Toggle row={row} disabled={running} report={report} />
          </div>
        </div>
        <ProviderNotes
          row={row}
          running={running}
          starting={starting}
          outcome={outcome}
          error={error}
        />
        {row.driver === "antigravity" && <AntigravitySetup row={row} />}
        <CollapsibleContent className="flex flex-col gap-4 border-t border-border/60 bg-muted/30 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Instance</dt>
              <dd className="font-mono text-ui-2xs leading-4 break-all">{row.instanceId}</dd>
              {row.installationMethod && (
                <>
                  <dt className="text-muted-foreground">Installed with</dt>
                  <dd>{row.installationMethod}</dd>
                </>
              )}
              {row.checkedAt && (
                <>
                  <dt className="text-muted-foreground">Version checked</dt>
                  <dd>{relativeTime(row.checkedAt)}</dd>
                </>
              )}
              {row.targetVersion && row.targetVersion !== row.version && (
                <>
                  <dt className="text-muted-foreground">Recommended</dt>
                  <dd>
                    {versionLabel(row.targetVersion)}, for compatibility. It may be older than the
                    latest release.
                  </dd>
                </>
              )}
            </dl>
            <Button
              size="sm"
              variant="outline"
              disabled={!row.installed}
              onClick={() => onOpenApps(row.instanceId)}
            >
              <LayoutGridIcon data-icon="inline-start" />
              Apps &amp; connections
            </Button>
          </div>
          <Fields row={row} report={report} local={local} />
          {removable && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              {confirming ? (
                <>
                  <span>Remove this provider’s settings from the host? Its login stays.</span>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={removing || running}
                    onClick={() => void remove()}
                  >
                    {removing && <Spinner data-icon="inline-start" />}
                    Remove
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  className="-ml-2 text-muted-foreground hover:text-destructive"
                  onClick={() => setConfirming(true)}
                >
                  Remove provider
                </Button>
              )}
            </div>
          )}
        </CollapsibleContent>
      </li>
    </Collapsible>
  );
}

function DisabledProvider({ row, report }: { row: ProviderRow; report: Report }) {
  return (
    <li className="flex min-w-0 items-center gap-3 px-4 py-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground opacity-70 grayscale [&_svg]:size-4">
        <ProviderIcon driverKind={row.driver} />
      </span>
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="truncate text-sm text-muted-foreground" title={row.name}>
          {row.name}
        </span>
        {row.version && (
          <span className="shrink-0 text-xs text-muted-foreground/70 tabular-nums">
            {versionLabel(row.version)}
          </span>
        )}
        {!row.installed && (
          <span className="shrink-0 text-xs text-muted-foreground/70">Not installed</span>
        )}
      </div>
      <Toggle row={row} disabled={false} report={report} />
    </li>
  );
}

function AddProvider({ drivers, report }: { drivers: string[]; report: Report }) {
  const [driver, setDriver] = useState(drivers[0] ?? "");
  const [instanceId, setInstanceId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      await changeProviders("create", {
        driver,
        instanceId,
        ...(displayName.trim() ? { displayName } : {}),
      });
      setInstanceId("");
      setDisplayName("");
    } catch (error) {
      report(fail(error, "The provider was not added."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Collapsible>
      <SettingsRow
        title="Add a provider"
        description="Another instance of a supported provider, such as a second account home."
        control={
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="outline" className="group">
              <PlusIcon data-icon="inline-start" />
              Add
              <ChevronDownIcon
                data-icon="inline-end"
                className="transition-transform group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
        }
      >
        <CollapsibleContent className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Provider
              <ChoicePicker
                label="Provider"
                value={driver}
                onChange={setDriver}
                options={drivers.map((value) => ({ value, label: providerLabel(value) }))}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Instance ID
              <Input
                value={instanceId}
                placeholder={`${driver}_work`}
                spellCheck={false}
                className="h-8 text-sm"
                onChange={(event) => setInstanceId(event.target.value)}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Name
              <Input
                value={displayName}
                className="h-8 text-sm"
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
          </div>
          <div>
            <Button
              size="sm"
              disabled={busy || !driver || !instanceId.trim()}
              onClick={() => void add()}
            >
              {busy && <Spinner data-icon="inline-start" />}
              Add provider
            </Button>
          </div>
        </CollapsibleContent>
      </SettingsRow>
    </Collapsible>
  );
}

function GroupLabel({ children, count }: { children: string; count: number }) {
  return (
    <p className="flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
      {children}
      <span className="text-muted-foreground/60 tabular-nums">{count}</span>
    </p>
  );
}

function ProviderList({
  view,
  report,
  local,
  onOpenApps,
}: {
  view: ReadyView;
  report: Report;
  local: boolean;
  onOpenApps: (instanceId: string) => void;
}) {
  const { enabled, disabled } = providerGroups(view.providers);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <GroupLabel count={enabled.length}>Enabled</GroupLabel>
        {enabled.length ? (
          <ul className="tot-card flex flex-col divide-y divide-border/60 overflow-hidden">
            {enabled.map((row) => (
              <EnabledProvider
                key={row.instanceId}
                row={row}
                report={report}
                local={local}
                onOpenApps={onOpenApps}
              />
            ))}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed px-4 py-3 text-xs text-muted-foreground">
            No provider is enabled. Turn one on below so Tot can work.
          </p>
        )}
      </div>
      {disabled.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <GroupLabel count={disabled.length}>Disabled</GroupLabel>
          <ul className="flex flex-col divide-y divide-dashed divide-border/70 rounded-xl border border-dashed">
            {disabled.map((row) => (
              <DisabledProvider key={row.instanceId} row={row} report={report} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * The selected Tot host's own providers: versions, update checks and instance settings, read from and
 * written to that host's Tot Chat backend. Tot owns this configuration and runs the installed provider
 * CLIs; sign-in stays with each CLI.
 */
export function ProviderSettings({
  onError,
  onOpenApps,
}: {
  onError: Report;
  onOpenApps: (instanceId: string) => void;
}) {
  const { snapshot, checking, requested, epoch } = useProviders();
  const [starting, setStarting] = useState(false);
  const local = currentMachine() === null;
  useEffect(() => {
    void refreshProviders();
  }, []);
  useEffect(() => setStarting(false), [epoch]);
  async function check() {
    try {
      await checkProviders(false);
    } catch (error) {
      onError(fail(error, "The update check did not finish."));
    }
  }
  async function updateAll(rows: ProviderRow[]) {
    const hostEpoch = machineEpoch();
    setStarting(true);
    try {
      const failures = await startUpdates(rows);
      if (hostEpoch !== machineEpoch()) return;
      const messages = rows.flatMap((row) =>
        failures[row.instanceId] ? [`${row.name}: ${failures[row.instanceId]}`] : [],
      );
      if (messages.length) onError(messages.join("\n"));
    } finally {
      if (hostEpoch === machineEpoch()) setStarting(false);
    }
  }
  if (snapshot.phase === "loading") return null;
  if (snapshot.phase !== "ready")
    return (
      <SettingsSection title="Providers">
        <SettingsRow
          title={
            snapshot.phase === "unsupported" ? "Update this Tot host" : "Providers unavailable"
          }
          description={
            snapshot.phase === "unsupported"
              ? "This host is older than provider management. Update its Tot to manage providers here."
              : snapshot.phase === "unavailable"
                ? snapshot.reason
                : snapshot.message
          }
          control={
            snapshot.phase === "error" && (
              <Button size="sm" variant="outline" onClick={() => void refreshProviders()}>
                Retry
              </Button>
            )
          }
        />
      </SettingsSection>
    );
  const { view } = snapshot;
  const eligible = updatable(view.providers, requested);
  const outdatedCount = view.providers.filter(outdated).length;
  return (
    <section className="flex flex-col gap-3">
      <SettingsSectionHeader
        title="Providers"
        description={`The AI tools Tot can use on ${view.host.name}. Each provider manages its own sign-in.`}
        action={
          <>
            {(eligible.length >= 2 || starting) && (
              <Button size="sm" disabled={starting} onClick={() => void updateAll(eligible)}>
                {starting ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <DownloadIcon data-icon="inline-start" />
                )}
                {starting ? "Updating…" : updateAllLabel(eligible.length, outdatedCount)}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              disabled={checking || !view.updateChecks}
              title={
                view.lastCheckedAt ? `Last checked ${relativeTime(view.lastCheckedAt)}` : undefined
              }
              onClick={() => void check()}
            >
              {checking ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" />
              )}
              {checking ? "Checking…" : "Check for updates"}
            </Button>
          </>
        }
      />
      {view.refreshError && (
        <p className="px-1 text-xs text-(--tot-waiting)">{view.refreshError}</p>
      )}
      <ProviderList view={view} report={onError} local={local} onOpenApps={onOpenApps} />
      <SettingsCard className="mt-1">
        <SettingsRow
          title={<label htmlFor="provider-update-checks">Check for updates automatically</label>}
          description={
            <>
              Looks up newer versions on {view.host.name}. Nothing installs until you press Update.
              {view.lastCheckedAt && ` Last checked ${relativeTime(view.lastCheckedAt)}.`}
            </>
          }
          control={
            <Switch
              id="provider-update-checks"
              checked={view.updateChecks}
              onCheckedChange={(enabled) =>
                void changeProviders("update-checks", { enabled }).catch((error) =>
                  onError(fail(error, "The setting was not saved.")),
                )
              }
            />
          }
        />
        {local && view.drivers.length > 0 && (
          <AddProvider drivers={view.drivers} report={onError} />
        )}
      </SettingsCard>
    </section>
  );
}
