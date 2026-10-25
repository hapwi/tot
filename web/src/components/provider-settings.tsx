import { useEffect, useState } from "react";
import {
  ChevronDownIcon,
  DownloadIcon,
  LayoutGridIcon,
  RefreshCwIcon,
  ServerCogIcon,
} from "lucide-react";
import { ProviderIcon } from "@/components/provider-icon";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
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

function signIn(row: ProviderRow) {
  if (!row.enabled) return "Disabled";
  if (!row.installed) return "Not installed";
  if (row.auth === "authenticated")
    return row.authLabel ? `Signed in · ${row.authLabel}` : "Signed in";
  return row.auth === "unauthenticated" ? "Not signed in" : "Sign-in not confirmed";
}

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
  const removable = local && !row.inUse && row.instanceId !== row.driver && row.config !== null;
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
  const versionLine = [
    row.version ? versionLabel(row.version) : null,
    signIn(row),
    row.instanceId !== row.driver ? row.instanceId : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <ProviderIcon driverKind={row.driver} className="size-4" />
          {row.name}
        </span>
      }
      description={
        <>
          <span className={cn(row.auth === "unauthenticated" && row.enabled && "text-destructive")}>
            {versionLine}
          </span>
          {row.auth === "unauthenticated" && row.enabled && row.installed && (
            <span className="block">Sign in with the provider’s own CLI on the Tot host.</span>
          )}
          {row.message && row.status !== "ready" && <span className="block">{row.message}</span>}
          {outdated(row) && (
            <span className="block text-foreground">
              Update available: {versionLabel(row.latestVersion!)}
              {!row.canUpdate &&
                `. ${row.versionMessage ?? "Update it with the app or tool that installed it."}`}
              {row.incompatible && ". It is not compatible with this Tot Chat build yet."}
            </span>
          )}
          {!outdated(row) && row.checkedAt && row.behindLatest === false && row.latestVersion && (
            <span className="block">Up to date · checked {relativeTime(row.checkedAt)}</span>
          )}
          {row.targetVersion && row.targetVersion !== row.version && (
            <span className="block">
              Compatibility recommendation: {versionLabel(row.targetVersion)}. This may be older
              than the latest release.
            </span>
          )}
          {row.config?.binaryPath && (
            <span className="block break-all">Executable: {row.config.binaryPath}</span>
          )}
          {row.installationMethod && (
            <span className="block">Installation: {row.installationMethod}</span>
          )}
          {running && (
            <span className="flex items-center gap-1.5">
              <Spinner className="size-3" />
              {starting && !updateActive(row) ? "Starting the update" : updateProgress(row)}
            </span>
          )}
          {!running && state && (state.status === "failed" || state.status === "unchanged") && (
            <span className={cn("block", state.status === "failed" && "text-destructive")}>
              {state.message}
              {state.output && (
                <details>
                  <summary className="cursor-pointer">Installer output</summary>
                  <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted p-2 text-[0.7rem] whitespace-pre-wrap">
                    {state.output}
                  </pre>
                </details>
              )}
            </span>
          )}
          {!running && outcome === "succeeded" && <span className="block">Updated.</span>}
          {error && <span className="block text-destructive">{error}</span>}
        </>
      }
      control={
        <>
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
        </>
      }
    >
      <Collapsible>
        <div className="flex flex-wrap items-center gap-1">
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="ghost" className="group -ml-2">
              Configure
              <ChevronDownIcon
                data-icon="inline-end"
                className="transition-transform group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <Button
            size="sm"
            variant="ghost"
            disabled={!row.enabled || !row.installed}
            onClick={() => onOpenApps(row.instanceId)}
          >
            <LayoutGridIcon data-icon="inline-start" />
            Apps &amp; connections
          </Button>
        </div>
        <CollapsibleContent className="flex flex-col gap-3 pt-2">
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
                    void run("remove", () =>
                      changeProviders("remove", { instanceId: row.instanceId }),
                    )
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
      </Collapsible>
    </SettingsRow>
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
      <SettingsSection title="Providers" icon={<ServerCogIcon />}>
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
    <SettingsSection
      title="Providers"
      icon={<ServerCogIcon />}
      action={
        <div className="flex items-center gap-2">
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
        </div>
      }
    >
      <SettingsRow
        title="Provider configuration"
        description={`Tot keeps its own provider settings on ${view.host.name} and runs the provider CLIs installed there. Sign in with each provider’s own CLI.`}
      />
      <SettingsRow
        title={<label htmlFor="provider-update-checks">Check for provider updates</label>}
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
      {view.providers.map((row) => (
        <ProviderItem
          key={row.instanceId}
          row={row}
          report={onError}
          local={local}
          onOpenApps={onOpenApps}
        />
      ))}
      {local && view.drivers.length > 0 && <AddProvider drivers={view.drivers} report={onError} />}
    </SettingsSection>
  );
}
