import { useEffect, useState } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  DownloadIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/icons";
import { machineEpoch } from "@/lib/machines";
import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useProviderUpdateChecks } from "@/hooks/use-provider-updates";
import {
  clearOutcome,
  dismissKeys,
  dismissedKeys,
  startUpdate,
  startUpdates,
  updatable,
  updateAllLabel,
  useProviders,
} from "@/lib/provider-store";
import {
  noticeRows,
  outdated,
  updateActive,
  updateKey,
  updateProgress,
  updateCandidate,
  versionLabel,
  type ProviderRow,
} from "../../../src/shared/provider-maintenance.ts";

const SUCCESS_VISIBLE_MS = 4000;
/** Notices closed through Settings stay closed for this window without being remembered as dismissed. */
const seen = new Set<string>();

function Progress({ row }: { row: ProviderRow }) {
  const progress = updateProgress(row) ?? "Starting the update";
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="truncate text-xs text-muted-foreground" title={progress}>
        {progress}…
      </p>
      <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full w-full animate-pulse rounded-full bg-primary opacity-60 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

function Failure({ message, output }: { message: string; output?: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs">
      <p className="rounded-lg border border-destructive/20 bg-destructive/8 px-2.5 py-2 leading-snug break-words text-destructive [overflow-wrap:anywhere]">
        {message}
      </p>
      {output && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">Installer output</summary>
          <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted p-2 text-[0.7rem] whitespace-pre-wrap">
            {output}
          </pre>
        </details>
      )}
    </div>
  );
}

/** Progress, result or error for one provider; renders nothing while the provider is only offered an update. */
function RowStatus({
  row,
  busy,
  outcome,
  error,
}: {
  row: ProviderRow;
  busy: boolean;
  outcome: string | undefined;
  error: string | undefined;
}) {
  const state = row.update;
  if (!busy && !outcome && !error) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {busy && <Progress row={row} />}
      {!busy && outcome === "succeeded" && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CheckIcon className="size-3 shrink-0 text-(--tot-settled)" />
          {row.version ? `Now ${versionLabel(row.version)}. ` : ""}New sessions use the update.
        </p>
      )}
      {!busy && outcome === "unchanged" && (
        <p className="text-xs text-muted-foreground">
          {state?.message ?? "The update finished, but the provider still looks outdated."}
        </p>
      )}
      {!busy && outcome === "failed" && (
        <Failure message={state?.message ?? "The update failed."} output={state?.output} />
      )}
      {error && <Failure message={error} />}
    </div>
  );
}

/**
 * The launch notice for newer provider versions on the selected Tot host. It only offers; an update runs
 * when the user presses Update, and its real progress and result come from that host's native update state.
 */
export function ProviderUpdateNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  useProviderUpdateChecks();
  const { snapshot, requested, outcomes, epoch } = useProviders();
  const [dismissed, setDismissed] = useState(() => new Set(dismissedKeys()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    setDismissed(new Set(dismissedKeys()));
    setErrors({});
    setStarting(false);
  }, [epoch]);
  const view = snapshot.phase === "ready" ? snapshot.view : null;
  const finished = Object.values(outcomes).filter((item) => item.outcome === "succeeded").length;
  const settled =
    view !== null &&
    requested.length === 0 &&
    Object.keys(outcomes).length > 0 &&
    Object.values(outcomes).every((item) => item.outcome === "succeeded") &&
    !view.providers.some(updateActive);
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => {
      for (const id of Object.keys(outcomes)) clearOutcome(id);
    }, SUCCESS_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [settled, outcomes]);
  if (!view) return null;

  const prompts = noticeRows(view.host.environmentId, view.providers, dismissed, seen);
  const engaged = view.providers.filter(
    (row) =>
      updateActive(row) ||
      requested.some((r) => r.instanceId === row.instanceId) ||
      outcomes[row.instanceId],
  );
  const shown = view.providers.filter((row) => prompts.includes(row) || engaged.includes(row));
  if (shown.length === 0) return null;

  const working = shown.some(
    (row) => updateActive(row) || requested.some((r) => r.instanceId === row.instanceId),
  );
  const failed = shown.some((row) => outcomes[row.instanceId]?.outcome === "failed");
  const single = shown.length === 1 ? shown[0] : null;
  const title = working
    ? single
      ? `Updating ${single.name}`
      : "Updating providers"
    : failed
      ? single
        ? `${single.name} update failed`
        : "Provider update failed"
      : engaged.length === shown.length && finished > 0 && !prompts.length
        ? single
          ? `${single.name} updated`
          : "Providers updated"
        : single?.latestVersion
          ? `${single.name} ${versionLabel(single.latestVersion)} available`
          : "Provider updates available";
  const eligible = updatable(shown, requested);
  const outdatedShown = shown.filter(outdated).length;
  const manual = shown.filter((row) => !row.canUpdate && !updateActive(row));

  function close() {
    const keys = prompts.map((row) => updateKey(view!.host.environmentId, row));
    dismissKeys(keys);
    for (const row of engaged) if (!updateActive(row)) clearOutcome(row.instanceId);
    setDismissed(new Set(dismissedKeys()));
  }
  function openSettings() {
    for (const row of prompts) seen.add(updateKey(view!.host.environmentId, row));
    for (const row of engaged) if (!updateActive(row)) clearOutcome(row.instanceId);
    setDismissed(new Set(dismissedKeys()));
    onOpenSettings();
  }
  async function update(row: ProviderRow) {
    setErrors(({ [row.instanceId]: _cleared, ...rest }) => rest);
    try {
      await startUpdate(row);
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [row.instanceId]: error instanceof Error ? error.message : "The update could not start.",
      }));
    }
  }
  async function updateAll() {
    const hostEpoch = machineEpoch();
    setErrors({});
    setStarting(true);
    try {
      const failures = await startUpdates(eligible);
      if (hostEpoch !== machineEpoch()) return;
      setErrors((current) => ({ ...current, ...failures }));
    } finally {
      if (hostEpoch === machineEpoch()) setStarting(false);
    }
  }
  function action(row: ProviderRow, size: "sm" | "xs" = "sm") {
    if (row.targetVersion)
      return (
        <Button size={size} variant="outline" onClick={onOpenSettings}>
          Review compatibility
        </Button>
      );
    const wasActive = updateActive(row) || requested.some((r) => r.instanceId === row.instanceId);
    return (
      <Button
        size={size}
        variant={size === "xs" ? "outline" : "default"}
        disabled={wasActive || !updateCandidate(row)}
        onClick={() => void update(row)}
      >
        {wasActive ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <DownloadIcon data-icon="inline-start" />
        )}
        {outcomes[row.instanceId]?.outcome === "failed" ? "Retry" : "Update"}
      </Button>
    );
  }

  const hostName = view.host.name;
  const context = manual.length
    ? manual
        .map(
          (row) =>
            `${row.name}: ${row.versionMessage ?? "Update with the app or tool that installed it."}`,
        )
        .join(" ")
    : single?.version
      ? `${versionLabel(single.version)} on ${hostName}`
      : `On ${hostName}`;
  const singleBusy =
    single !== null &&
    (updateActive(single) || requested.some((r) => r.instanceId === single.instanceId));
  const singleOutcome = single ? outcomes[single.instanceId]?.outcome : undefined;
  const singleAction = single !== null && outdatedAction(single, false, singleOutcome);

  const tone = failed
    ? "bg-destructive/12 text-destructive"
    : !working && finished > 0 && !prompts.length
      ? "bg-(--tot-settled)/12 text-(--tot-settled)"
      : "bg-muted text-foreground";
  return (
    <div
      role="status"
      aria-live="polite"
      title={`Provider updates on ${hostName}`}
      className="fixed top-[calc(3.5rem+var(--tot-safe-top,0px))] right-4 z-50 flex w-[21rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${tone}`}
        >
          {failed ? (
            <TriangleAlertIcon className="size-4" />
          ) : single ? (
            <ProviderIcon driverKind={single.driver} className="size-4" />
          ) : (
            <DownloadIcon className="size-4" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-sm leading-5 font-semibold break-words">{title}</p>
          {!working && !failed && !singleOutcome && (
            <p
              className={`text-xs text-muted-foreground tabular-nums ${manual.length ? "break-words" : "truncate"}`}
              title={`On ${hostName}`}
            >
              {single?.version && single.latestVersion && !manual.length ? (
                <span className="inline-flex items-center gap-1">
                  {versionLabel(single.version)}
                  <ArrowRightIcon aria-label="to" className="size-3 opacity-60" />
                  <span className="font-medium text-foreground">
                    {versionLabel(single.latestVersion)}
                  </span>
                  <span className="opacity-60">·</span>
                  {hostName}
                </span>
              ) : (
                context
              )}
            </p>
          )}
        </div>
        {!working && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="-mt-0.5 -mr-1 shrink-0 text-muted-foreground"
            aria-label="Dismiss provider update notice"
            onClick={close}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {single && (
        <div className="empty:hidden">
          <RowStatus
            row={single}
            busy={singleBusy}
            outcome={singleOutcome}
            error={errors[single.instanceId]}
          />
        </div>
      )}
      {!single && (
        <div className="flex flex-col divide-y divide-border/60 rounded-lg bg-muted/50">
          {shown.map((row) => {
            const busy =
              updateActive(row) || requested.some((r) => r.instanceId === row.instanceId);
            const outcome = outcomes[row.instanceId]?.outcome;
            return (
              <div key={row.instanceId} className="flex min-w-0 flex-col gap-2 px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 text-sm">
                    <ProviderIcon driverKind={row.driver} className="size-4 shrink-0" />
                    <span className="truncate font-medium" title={row.name}>
                      {row.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {row.latestVersion ? versionLabel(row.latestVersion) : ""}
                    </span>
                  </span>
                  {outdatedAction(row, busy, outcome) && action(row, "xs")}
                </div>
                <div className="empty:hidden">
                  <RowStatus
                    row={row}
                    busy={busy}
                    outcome={outcome}
                    error={errors[row.instanceId]}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-1.5 text-muted-foreground"
          onClick={openSettings}
        >
          Provider settings
        </Button>
        <div className="flex flex-wrap justify-end gap-1.5">
          {(eligible.length >= 2 || starting) && (
            <Button size="sm" disabled={starting} onClick={() => void updateAll()}>
              {starting ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <DownloadIcon data-icon="inline-start" />
              )}
              {starting ? "Updating…" : updateAllLabel(eligible.length, outdatedShown)}
            </Button>
          )}
          {single && singleAction && action(single)}
        </div>
      </div>
    </div>
  );
}

/** Update is offered for a row that can be updated here, or whose last try failed and can be retried. */
function outdatedAction(row: ProviderRow, busy: boolean, outcome: string | undefined) {
  return busy || outcome === "failed" || updateCandidate(row);
}

