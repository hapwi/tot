import { useEffect, useState } from "react";
import { ChevronDownIcon, DownloadIcon, LayoutGridIcon, RefreshCwIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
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
} from "@/lib/provider-store";
import { currentMachine, machineEpoch } from "@/lib/machines";
import { cn } from "@/lib/utils";
import {
  outdated,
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
  const initial = deriveFieldsInitial(row, config);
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
    <label className="flex flex-col gap-1 text-xs text-muted-foreground" key={key}>
      {label}
      <Input
        value={draft[key]}
        placeholder={placeholder}
        disabled={busy || (path && !local)}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      {row.managedBy !== null && (
        <p className="text-xs text-muted-foreground">
          This host runs an older Tot that still syncs this provider from T3 Code. Update the host’s
          Tot if a change is not saved.
        </p>
      )}
      {!config && (
        <p className="text-xs text-muted-foreground">
          Built in. Saving creates this provider’s settings on the host.
        </p>
      )}
      {field("displayName", "Name", row.driver)}
      {field("binaryPath", "Binary path", providerLabel(row.driver).toLowerCase(), true)}
      {field("homePath", "Home or config directory", "Default", true)}
      {field("launchArgs", "Launch arguments", "None", true)}
      {!local && (
        <p className="text-xs text-muted-foreground">
          Paths change only from Tot on the host computer.
        </p>
      )}
      {config && (config.customModels > 0 || config.environment.length > 0) && (
        <p className="text-xs text-muted-foreground">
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
      <div>
        <Button size="sm" disabled={busy || changed.length === 0} onClick={() => void save()}>
          {busy && <Spinner data-icon="inline-start" />}
          Save
        </Button>
      </div>
    </div>
  );
}

function ProviderItem({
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
  const { requested, outcomes } = useProviders();
  const [busy, setBusy] = useState<"toggle" | "remove" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const starting = requested.some((request) => request.instanceId === row.instanceId);
  const running = updateActive(row) || starting;
  const outcome = outcomes[row.instanceId]?.outcome;
  const state = row.update;
  const removable = deriveProviderItemRemovable(local, row);
  async function run(kind: "toggle" | "remove", work: () => Promise<void>) {
    setBusy(kind);
    try {
      await work();
    } catch (cause) {
      report(fail(cause, "The provider change was not applied."));
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  }
  async function update() {
    setError(null);
    try {
      await startUpdate(row);
    } catch (cause) {
      setError(fail(cause, "The update could not start."));
    }
  }
  const ready = deriveProviderItemReady(row);
  const needsSignIn = deriveProviderItemNeedsSignIn(row);
  const chip = deriveProviderItemChip(row, ready);
  return (
    <li
      className={cn(
        "min-w-0 rounded-xl border transition-colors",
        row.enabled ? "tot-card" : "border-dashed bg-transparent",
      )}
    >
      <ProviderItemDetails2 sectionState={{ row, chip, busy, running, run }} />

      <ProviderStatusNotes
        row={row}
        needsSignIn={needsSignIn}
        running={running}
        starting={starting}
        outcome={outcome}
        error={error}
      />

      {row.enabled && (
        <ProviderItemDetails
          sectionState={{
            row,
            onOpenApps,
            running,
            update,
            state,
            report,
            local,
            removable,
            confirming,
            busy,
            run,
            setConfirming,
          }}
        />
      )}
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
        description="Another instance of a provider this Tot Chat build supports, such as a second account home."
        control={
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="outline" className="group">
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
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Provider
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
              value={driver}
              onChange={(event) => setDriver(event.target.value)}
            >
              {drivers.map((value) => (
                <option key={value} value={value}>
                  {providerLabel(value)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Instance ID
            <Input
              value={instanceId}
              placeholder={`${driver}_work`}
              spellCheck={false}
              onChange={(event) => setInstanceId(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Name
            <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          </label>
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
  return (
    <ProviderSettingsSection
      sectionState={{
        view,
        eligible,
        starting,
        updateAll,
        checking,
        check,
        onError,
        local,
        onOpenApps,
      }}
    />
  );
}

function deriveProviderItemChip(row: ProviderRow, ready: boolean): { label: string; tone: string } {
  return !row.enabled
    ? { label: "Off", tone: "text-muted-foreground before:hidden" }
    : !row.installed
      ? { label: "Not installed", tone: "text-muted-foreground before:hidden" }
      : ready
        ? { label: row.authLabel ?? "Signed in", tone: "text-(--tot-settled)" }
        : { label: "Sign in needed", tone: "text-(--tot-waiting)" };
}

function deriveProviderItemNeedsSignIn(row: ProviderRow): boolean {
  return row.enabled && row.installed && row.auth !== "authenticated";
}

function deriveProviderItemReady(row: ProviderRow): boolean {
  return row.enabled && row.installed && row.auth === "authenticated";
}

function deriveProviderItemRemovable(local: boolean, row: ProviderRow): boolean {
  return local && !row.inUse && row.instanceId !== row.driver && row.config !== null;
}

function deriveFieldsInitial(
  row: ProviderRow,
  config: {
    binaryPath: string;
    homePath: string;
    launchArgs: string;
    customModels: number;
    environment: string[];
  } | null,
): { displayName: string; binaryPath: string; homePath: string; launchArgs: string } {
  return {
    displayName: row.name === row.instanceId ? "" : row.name,
    binaryPath: config?.binaryPath ?? "",
    homePath: config?.homePath ?? "",
    launchArgs: config?.launchArgs ?? "",
  };
}

function ProviderSettingsSection({
  sectionState,
}: {
  sectionState: {
    view: Extract<ReturnType<typeof useProviders>["snapshot"], { phase: "ready" }>["view"];
    eligible: ReturnType<typeof updatable>;
    starting: boolean;
    updateAll: (rows: ProviderRow[]) => Promise<void>;
    checking: ReturnType<typeof useProviders>["checking"];
    check: () => Promise<void>;
    onError: Parameters<typeof ProviderSettings>[0]["onError"];
    local: boolean;
    onOpenApps: Parameters<typeof ProviderSettings>[0]["onOpenApps"];
  };
}) {
  const { view, eligible, starting, updateAll, checking, check, onError, local, onOpenApps } =
    sectionState;
  return (
    <section className="flex flex-col gap-3">
      <SettingsSectionHeader
        title="Providers"
        description={`The AI tools Tot can use on ${view.host.name}. Each signs in through its own CLI.`}
        action={
          <>
            {(eligible.length >= 2 || starting) && (
              <Button size="sm" disabled={starting} onClick={() => void updateAll(eligible)}>
                {starting ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <DownloadIcon data-icon="inline-start" />
                )}
                {starting
                  ? "Updating…"
                  : updateAllLabel(eligible.length, view.providers.filter(outdated).length)}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={checking || !view.updateChecks}
              onClick={() => void check()}
            >
              {checking ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" />
              )}
              Check for updates
            </Button>
          </>
        }
      />
      <ul className="flex flex-col gap-2.5">
        {view.providers.map((row) => (
          <ProviderItem
            key={row.instanceId}
            row={row}
            report={onError}
            local={local}
            onOpenApps={onOpenApps}
          />
        ))}
      </ul>
      <SettingsCard className="mt-2">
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

function ProviderItemContent({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["row"];
    report: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["report"];
    local: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["local"];
    removable: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["removable"];
    confirming: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["confirming"];
    busy: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["busy"];
    running: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["running"];
    run: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["run"];
    setConfirming: Parameters<typeof ProviderItemDetails>[0]["sectionState"]["setConfirming"];
  };
}) {
  const { row, report, local, removable, confirming, busy, running, run, setConfirming } =
    sectionState;
  return (
    <CollapsibleContent className="flex flex-col gap-3 border-t border-border/50 px-4 py-3">
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>Instance: {row.instanceId}</p>
        {row.config?.binaryPath && <p className="break-all">Executable: {row.config.binaryPath}</p>}
        {row.installationMethod && <p>Installation: {row.installationMethod}</p>}
        {row.checkedAt && <p>Last update check: {relativeTime(row.checkedAt)}</p>}
        {row.targetVersion && row.targetVersion !== row.version && (
          <p>
            Compatibility recommendation: {versionLabel(row.targetVersion)}. This may be older than
            the latest release.
          </p>
        )}
      </div>
      <Fields row={row} report={report} local={local} />
      {removable &&
        (confirming ? (
          <div className="flex items-center gap-2 text-xs">
            Remove this provider’s settings from the host? Its login stays where it is.
            <Button
              size="sm"
              variant="destructive"
              disabled={busy !== null || running}
              onClick={() =>
                void run("remove", () => changeProviders("remove", { instanceId: row.instanceId }))
              }
            >
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </div>
        ) : (
          <div>
            <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
              Remove
            </Button>
          </div>
        ))}
    </CollapsibleContent>
  );
}

function ProviderItemDetails({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ProviderItem>[0]["row"];
    onOpenApps: Parameters<typeof ProviderItem>[0]["onOpenApps"];
    running: boolean;
    update: () => Promise<void>;
    state: NonNullable<Parameters<typeof ProviderItem>[0]["row"]>["update"];
    report: Parameters<typeof ProviderItem>[0]["report"];
    local: Parameters<typeof ProviderItem>[0]["local"];
    removable: ReturnType<typeof deriveProviderItemRemovable>;
    confirming: boolean;
    busy: "toggle" | "remove" | null;
    run: (kind: "toggle" | "remove", work: () => Promise<void>) => Promise<void>;
    setConfirming: import("react").Dispatch<import("react").SetStateAction<boolean>>;
  };
}) {
  const {
    row,
    onOpenApps,
    running,
    update,
    state,
    report,
    local,
    removable,
    confirming,
    busy,
    run,
    setConfirming,
  } = sectionState;
  return (
    <Collapsible className="border-t border-border/50">
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!row.installed}
          onClick={() => onOpenApps(row.instanceId)}
        >
          <LayoutGridIcon data-icon="inline-start" />
          Apps &amp; connections
        </Button>
        {(updateCandidate(row) || running) && (
          <Button size="sm" disabled={running} onClick={() => void update()}>
            {running ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <DownloadIcon data-icon="inline-start" />
            )}
            {state?.status === "failed"
              ? "Retry"
              : row.targetVersion
                ? "Use recommended version"
                : "Update"}
          </Button>
        )}
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost" className="group ml-auto text-muted-foreground">
            Settings
            <ChevronDownIcon
              data-icon="inline-end"
              className="transition-transform group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
      </div>
      <ProviderItemContent
        sectionState={{
          row,
          report,
          local,
          removable,
          confirming,
          busy,
          running,
          run,
          setConfirming,
        }}
      />
    </Collapsible>
  );
}

function ProviderItemDetails2({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ProviderItem>[0]["row"];
    chip: ReturnType<typeof deriveProviderItemChip>;
    busy: "toggle" | "remove" | null;
    running: boolean;
    run: (kind: "toggle" | "remove", work: () => Promise<void>) => Promise<void>;
  };
}) {
  const { row, chip, busy, running, run } = sectionState;
  return (
    <div className="flex min-w-0 items-center gap-3.5 p-4">
      <span className={cn("tot-card-tile size-10 [&_svg]:size-5", !row.enabled && "opacity-50")}>
        <ProviderIcon driverKind={row.driver} />
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "flex items-center gap-2 text-sm font-medium",
            !row.enabled && "text-muted-foreground",
          )}
        >
          {row.name}
          {row.version && (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              {versionLabel(row.version)}
            </span>
          )}
        </p>
        <span className={cn("tot-status-chip mt-1 truncate", chip.tone)}>{chip.label}</span>
      </div>
      <Switch
        aria-label={`Enable ${row.name}`}
        checked={row.enabled}
        disabled={busy !== null || row.inUse || running}
        onCheckedChange={(enabled) =>
          void run("toggle", () =>
            changeProviders("settings", { instanceId: row.instanceId, enabled }),
          )
        }
      />
    </div>
  );
}

function ProviderItemDetails3({
  sectionState,
}: {
  sectionState: {
    running: boolean;
    state: NonNullable<Parameters<typeof ProviderItem>[0]["row"]>["update"];
  };
}) {
  const { running, state } = sectionState;
  return (
    !running &&
    state &&
    (state.status === "failed" || state.status === "unchanged") && (
      <div className={cn(state.status === "failed" && "text-destructive")}>
        {state.message}
        {state.output && (
          <details>
            <summary className="cursor-pointer">Installer output</summary>
            <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted p-2 text-ui-2xs whitespace-pre-wrap">
              {state.output}
            </pre>
          </details>
        )}
      </div>
    )
  );
}

function providerNoteVisibility(
  row: ProviderRow,
  needsSignIn: boolean,
  running: boolean,
  outcome: string | undefined,
  error: string | null,
) {
  const flags = {
    signIn: needsSignIn,
    message: Boolean(row.message && row.status !== "ready" && row.enabled),
    outdated: outdated(row),
    running,
    result:
      !running &&
      Boolean(row.update && (row.update.status === "failed" || row.update.status === "unchanged")),
    updated: !running && outcome === "succeeded",
    error: Boolean(error),
  };
  return { ...flags, any: Object.values(flags).some(Boolean) };
}
function ProviderStatusNotes({
  row,
  needsSignIn,
  running,
  starting,
  outcome,
  error,
}: {
  row: ProviderRow;
  needsSignIn: boolean;
  running: boolean;
  starting: boolean;
  outcome: string | undefined;
  error: string | null;
}) {
  const state = row.update;
  const flags = providerNoteVisibility(row, needsSignIn, running, outcome, error);
  if (!flags.any) return null;
  return (
    <div className="flex flex-col gap-1 px-4 pb-3 text-xs text-muted-foreground">
      {flags.signIn && (
        <p className="text-(--tot-waiting)">
          Sign in with {row.name}’s own CLI on the Tot host, then refresh.
        </p>
      )}
      {flags.message && <p>{row.message!.replace("T3 Code settings", "Tot settings")}</p>}
      {flags.outdated && (
        <p className="text-foreground">
          Update available: {versionLabel(row.latestVersion!)}
          {!row.canUpdate &&
            `. ${row.versionMessage ?? "Update it with the app or tool that installed it."}`}
          {row.incompatible && ". It is not compatible with this Tot Chat build yet."}
        </p>
      )}
      {running && (
        <p className="flex items-center gap-1.5">
          <Spinner className="size-3" />
          {starting && !updateActive(row) ? "Starting the update" : updateProgress(row)}
        </p>
      )}
      {<ProviderItemDetails3 sectionState={{ running, state }} />}
      {flags.updated && <p>Updated.</p>}
      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}
