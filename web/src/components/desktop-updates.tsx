import { keyedEntries } from "@/lib/keyed-entries";
import { useEffect, useRef, useState } from "react";
import { useUpdateEverythingRunner } from "@/hooks/use-update-everything";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  CircleArrowDownIcon,
  CircleCheckIcon,
  PackageCheckIcon,
  RotateCwIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import type { UpdateState } from "../../../desktop/updates.ts";
import {
  installStageLabels,
  updateControl,
  updateLabels as labels,
  updateStep,
  useDesktopUpdates,
  type UpdateStep,
} from "@/hooks/use-desktop-updates";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useProviders } from "@/lib/provider-store";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  outdated,
  updateActive,
  updateProgress,
  versionLabel,
  type ProviderRow,
} from "../../../src/shared/provider-maintenance.ts";

function updateTitle(state: UpdateState, step: UpdateStep) {
  if (state.phase === "error" && step === "check") return "Check for updates";
  if (state.phase === "error") return step === "install" ? "Restart failed" : "Download failed";
  if (step === "installing") return installStageLabels[state.installStage ?? "preparing"];
  if (step === "downloading")
    return {
      authorizing: "Preparing download",
      downloading: "Downloading update",
      "downloading-changes": "Downloading changes",
      verifying: "Verifying update",
      unpacking: "Unpacking update",
      preparing: "Preparing installation",
    }[state.downloadStage ?? "downloading"];
  if (step === "install") return "Ready to install";
  return "Update available";
}

const tones = {
  info: "text-primary",
  done: "text-(--tot-settled)",
  error: "text-destructive",
};

function StatusIcon({ state, step }: { state: UpdateState; step: UpdateStep }) {
  const tone = state.phase === "error" ? "error" : step === "install" ? "done" : "info";
  return (
    <span aria-hidden className={cn("tot-card-tile size-8", tones[tone])}>
      {state.phase === "error" ? (
        <TriangleAlertIcon className="size-4" />
      ) : step === "downloading" || step === "installing" ? (
        <Spinner role="presentation" className="size-4 motion-reduce:animate-none" />
      ) : step === "install" ? (
        <PackageCheckIcon className="size-4" />
      ) : (
        <CircleArrowDownIcon className="size-4" />
      )}
    </span>
  );
}

/** Plain text only: notes come from the release and are bounded and stripped before they reach here. */
export function UpdateDetails({ state, step }: { state: UpdateState; step: UpdateStep }) {
  const progress = Math.round(state.progress ?? 0);
  const releases = deriveUpdateDetailsReleases(state);
  const transferring =
    step === "downloading" &&
    ["downloading", "downloading-changes"].includes(state.downloadStage ?? "downloading");
  return (
    <section
      aria-busy={step === "downloading" || step === "installing" || undefined}
      aria-label="Tot update"
      className="flex min-w-0 flex-col gap-3 text-left"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <StatusIcon state={state} step={step} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">{updateTitle(state, step)}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {state.track === "alpha" ? "Alpha" : "Stable"}
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground tabular-nums">
            <span className="break-all">v{state.currentVersion}</span>
            {state.version && (
              <>
                <ArrowRightIcon aria-label="to" className="size-3 shrink-0 opacity-60" />
                <span className="font-medium break-all text-foreground">v{state.version}</span>
              </>
            )}
          </div>
        </div>
      </div>
      {(step === "downloading" || step === "installing") && (
        <UpdateDetailsDetails sectionState={{ state, step, transferring, progress }} />
      )}
      {state.phase === "error" && state.error && (
        <p className="rounded-lg border border-destructive/20 bg-destructive/8 px-2.5 py-2 text-xs leading-snug break-words text-destructive">
          {state.error}
        </p>
      )}
      <div className="flex flex-col gap-3 rounded-lg bg-muted/50 p-3">
        {releases.map((release) => (
          <div key={release.version} className="flex flex-col gap-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              {release.version ? `What’s new in v${release.version}` : "What’s new"}
            </div>
            {!release.notes && (
              <p className="text-xs text-muted-foreground">Release notes unavailable.</p>
            )}
            <ul className="flex flex-col gap-1.5 text-xs leading-snug break-words text-foreground/85">
              {keyedEntries(release.notes?.items ?? []).map(({ value: item, key }) => (
                <li key={key} className="flex gap-2">
                  <span
                    aria-hidden
                    className="mt-[0.45em] size-1 shrink-0 rounded-full bg-muted-foreground/60"
                  />
                  <span className="min-w-0">{item}</span>
                </li>
              ))}
            </ul>
            {release.notes && release.notes.more > 0 && (
              <div className="text-xs text-muted-foreground">
                +{release.notes.more} more in the release notes
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The footnote under the action, only when pressing it does something worth knowing first. */
function updateNote(state: UpdateState, step: UpdateStep) {
  if (state.mode !== "automatic") return state.manualReason ?? "This build is installed manually.";
  return step === "install" ? "Tot reopens after restarting." : null;
}

function ProgressRing({ percent }: { percent: number }) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
      <circle cx="8" cy="8" r={radius} fill="none" strokeWidth="2" className="stroke-muted" />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        className="stroke-primary"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - percent / 100)}
      />
    </svg>
  );
}

/** Newer provider versions on the selected host, read from the shared provider state rather than the toast. */
function ProviderUpdateSummary({
  rows,
  host,
  busy,
  onOpenProviderSettings,
}: {
  rows: ProviderRow[];
  host: string;
  busy: (row: ProviderRow) => boolean;
  onOpenProviderSettings: () => void;
}) {
  return (
    <section aria-label="Provider updates" className="flex min-w-0 flex-col gap-2 text-left">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          {rows.some(busy) ? "Updating providers" : "Provider updates"}
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={host}>
          {host}
        </span>
      </div>
      <ul className="flex flex-col gap-1.5 text-xs">
        {rows.map((row) => (
          <li key={row.instanceId} className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
              <span className="min-w-0 font-medium break-words">{row.name}</span>
              <span className="min-w-0 text-muted-foreground tabular-nums">
                {row.version ? `${versionLabel(row.version)} → ` : ""}
                {row.latestVersion ? versionLabel(row.latestVersion) : ""}
              </span>
            </span>
            {busy(row) ? (
              <span className="break-words text-muted-foreground">
                {updateProgress(row) ?? "Starting the update"}
              </span>
            ) : row.update?.status === "failed" ? (
              <span className="break-words text-destructive">
                {row.update.message ?? "The last update failed."}
              </span>
            ) : (
              !row.canUpdate && (
                <span className="text-muted-foreground">
                  {row.versionMessage ?? "Updates with the tool that installed it."}
                </span>
              )
            )}
          </li>
        ))}
      </ul>
      <Button variant="outline" size="sm" onClick={onOpenProviderSettings}>
        Provider settings
      </Button>
    </section>
  );
}

/**
 * Stays in the header whenever the app or a provider has an update, however the toast was dismissed.
 * Hover or keyboard focus previews it; for an app update a tap on touch previews first, so nothing
 * downloads until the button is pressed deliberately. With only provider updates, pressing it opens
 * the Providers settings, which own the actions.
 */
export function DesktopUpdateButton({
  onOpenProviderSettings,
}: {
  onOpenProviderSettings: () => void;
}) {
  // Always mounted, so an "Update everything" plan continues after the host's reload.
  useUpdateEverythingRunner();
  const { state, error, run } = useDesktopUpdates();
  const { snapshot, requested } = useProviders();
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const closing = useRef<number | undefined>(undefined);
  const step = state?.hostUpdate ? null : updateStep(state);
  const view = snapshot.phase === "ready" ? snapshot.view : null;
  const busy = (row: ProviderRow) =>
    updateActive(row) || requested.some((item) => item.instanceId === row.instanceId);
  const providers = deriveDesktopUpdateButtonProviders(view, busy);
  const providersBusy = providers.some(busy);
  const hostUpdate = state?.hostUpdate;
  if ((!state || !step) && !hostUpdate && providers.length === 0)
    return state?.phase === "current" && state.confirmedCurrentAt ? (
      <UpToDate key={state.confirmedCurrentAt} at={state.confirmedCurrentAt} />
    ) : null;
  const act = () => {
    if (!step && hostUpdate) return setOpen(true);
    if (!step) return onOpenProviderSettings();
    if (step === "downloading" || step === "installing") return;
    void run(step === "release" ? "release" : step);
  };
  const show = () => {
    window.clearTimeout(closing.current);
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setOpen(false), 150);
  };
  const providerLabel = deriveDesktopUpdateButtonProviderLabel(providersBusy, providers);
  const appLabel = deriveDesktopUpdateButtonAppLabel(step, state);
  const hostLabel = deriveDesktopUpdateButtonHostLabel(hostUpdate);
  const label = deriveDesktopUpdateButtonLabel(step, providers, appLabel, providerLabel, hostLabel);
  const hostBusy = hostUpdate?.phase === "waiting";
  const working = deriveDesktopUpdateButtonWorking(step, providersBusy, hostBusy);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <DesktopUpdateButtonAnchor
        sectionState={{
          label,
          working,
          step,
          touched,
          show,
          hide,
          open,
          act,
          state,
          hostBusy,
          providersBusy,
        }}
      />
      <PopoverContent
        align="end"
        side="bottom"
        className="block max-h-[min(32rem,calc(var(--radix-popover-content-available-height)_-_1rem))] w-80 max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          // The button decides for itself: a second tap acts, it must not be swallowed as a dismissal.
          if ((event.target as Element | null)?.closest?.("[data-update-trigger]"))
            event.preventDefault();
        }}
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocus={show}
      >
        <DesktopUpdateButtonDetails
          sectionState={{
            state,
            step,
            error,
            act,
            hostUpdate,
            view,
            providers,
            busy,
            onOpenProviderSettings,
            hostLabel,
            run,
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function deriveDesktopUpdateButtonWorking(
  step: UpdateStep | null,
  providersBusy: boolean,
  hostBusy: boolean,
): boolean {
  return step === "downloading" || step === "installing" || (!step && providersBusy) || hostBusy;
}

function deriveDesktopUpdateButtonLabel(
  step: UpdateStep | null,
  providers: ProviderRow[],
  appLabel: string,
  providerLabel: string,
  hostLabel: "" | "Tot update available" | "Updating Tot" | "Tot update needs attention",
): string {
  return [
    step
      ? providers.length
        ? `${appLabel}; ${providerLabel}`
        : appLabel
      : providers.length
        ? providerLabel
        : "",
    hostLabel,
  ]
    .filter(Boolean)
    .join("; ");
}

function deriveDesktopUpdateButtonHostLabel(
  hostUpdate: import("../../../src/shared/host-update.ts").HostUpdateStatus | undefined,
): "" | "Tot update available" | "Updating Tot" | "Tot update needs attention" {
  return hostUpdate
    ? hostUpdate.phase === "available"
      ? "Tot update available"
      : hostUpdate.phase === "waiting"
        ? "Updating Tot"
        : "Tot update needs attention"
    : "";
}

function deriveDesktopUpdateButtonAppLabel(
  step: UpdateStep | null,
  state: UpdateState | null,
): string {
  return step && state
    ? `${step === "downloading" || step === "installing" ? updateTitle(state, step) : labels[step]}${state.version ? ` ${state.version}` : ""}`
    : "";
}

function deriveDesktopUpdateButtonProviderLabel(
  providersBusy: boolean,
  providers: ProviderRow[],
): string {
  return providersBusy
    ? "Updating providers"
    : providers.length === 1
      ? `${providers[0]!.name} update available`
      : "Provider updates available";
}

function deriveDesktopUpdateButtonProviders(
  view: {
    available: true;
    refreshing?: boolean;
    refreshError?: string;
    host: { name: string; environmentId: string };
    updateChecks: boolean;
    lastCheckedAt: string | null;
    drivers: string[];
    providers: ProviderRow[];
  } | null,
  busy: (row: ProviderRow) => boolean,
): ProviderRow[] {
  return view
    ? view.providers.filter((row) => (outdated(row) && !row.incompatible) || busy(row))
    : [];
}

function deriveUpdateDetailsReleases(
  state: UpdateState,
): { version: string; notes?: { items: string[]; more: number } }[] {
  return state.releases?.length
    ? state.releases
    : [{ version: state.version ?? "", notes: state.notes }];
}

function DesktopUpdateButtonSection({
  sectionState,
}: {
  sectionState: {
    hostUpdate: Parameters<typeof DesktopUpdateButtonDetails>[0]["sectionState"]["hostUpdate"];
    hostLabel: Parameters<typeof DesktopUpdateButtonDetails>[0]["sectionState"]["hostLabel"];
    state: Parameters<typeof DesktopUpdateButtonDetails>[0]["sectionState"]["state"];
    run: Parameters<typeof DesktopUpdateButtonDetails>[0]["sectionState"]["run"];
  };
}) {
  const { hostUpdate, hostLabel, state, run } = sectionState;
  if (!hostUpdate) return null;
  return (
    <section
      aria-label="Tot update"
      aria-busy={hostUpdate.phase === "waiting" || undefined}
      className="flex flex-col gap-1 text-left"
      role="status"
    >
      <span className="text-sm font-medium">{hostLabel}</span>
      <span className="text-xs text-muted-foreground">v{hostUpdate.version}</span>
      {hostUpdate.phase === "waiting" && (
        <UpdateBar percent={hostUpdate.progress} label={`${hostLabel} v${hostUpdate.version}`} />
      )}
      <p
        className={cn(
          "text-xs break-words",
          hostUpdate.phase === "error" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {hostUpdate.reason}{" "}
        {hostUpdate.phase === "waiting" && "You can keep using Tot; it will retry automatically."}
      </p>
      {state && updateControl(state).action === "host" && (
        <Button variant="outline" size="sm" onClick={() => void run("host")}>
          {updateControl(state).label}
        </Button>
      )}
    </section>
  );
}

/** A measured bar when there is a percent, otherwise a calm indeterminate one. */
function UpdateBar({ percent, label }: { percent?: number; label: string }) {
  const measured = typeof percent === "number";
  return (
    <div
      role={measured ? "progressbar" : undefined}
      aria-label={measured ? label : undefined}
      aria-valuemin={measured ? 0 : undefined}
      aria-valuemax={measured ? 100 : undefined}
      aria-valuenow={measured ? percent : undefined}
      className="my-1 h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          "h-full rounded-full bg-primary transition-[width] duration-300 motion-reduce:transition-none",
          !measured && "w-full animate-pulse opacity-60 motion-reduce:animate-none",
        )}
        style={measured ? { width: `${percent}%` } : undefined}
      />
    </div>
  );
}

function UpdateDetailsDetails({
  sectionState,
}: {
  sectionState: {
    state: Parameters<typeof UpdateDetails>[0]["state"];
    step: Parameters<typeof UpdateDetails>[0]["step"];
    transferring: boolean;
    progress: number;
  };
}) {
  const { state, step, transferring, progress } = sectionState;
  return (
    <div className="flex flex-col gap-1.5" role="status">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{updateTitle(state, step)}…</span>
        {transferring && <span className="tabular-nums">{progress}%</span>}
      </div>
      <div
        role={transferring ? "progressbar" : undefined}
        aria-label={transferring ? updateTitle(state, step) : undefined}
        aria-valuemin={transferring ? 0 : undefined}
        aria-valuemax={transferring ? 100 : undefined}
        aria-valuenow={transferring ? progress : undefined}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full bg-primary transition-[width] duration-300 motion-reduce:transition-none",
            !transferring && "w-full animate-pulse opacity-60 motion-reduce:animate-none",
          )}
          style={transferring ? { width: `${progress}%` } : undefined}
        />
      </div>
    </div>
  );
}

function DesktopUpdateButtonDetails({
  sectionState,
}: {
  sectionState: {
    state: ReturnType<typeof useDesktopUpdates>["state"];
    step: UpdateStep | null;
    error: ReturnType<typeof useDesktopUpdates>["error"];
    act: () => void;
    hostUpdate: NonNullable<ReturnType<typeof useDesktopUpdates>["state"]>["hostUpdate"];
    view: {
      available: true;
      refreshing?: boolean;
      refreshError?: string;
      host: { name: string; environmentId: string };
      updateChecks: boolean;
      lastCheckedAt: string | null;
      drivers: string[];
      providers: ProviderRow[];
    } | null;
    providers: ReturnType<typeof deriveDesktopUpdateButtonProviders>;
    busy: (row: ProviderRow) => boolean;
    onOpenProviderSettings: Parameters<typeof DesktopUpdateButton>[0]["onOpenProviderSettings"];
    hostLabel: ReturnType<typeof deriveDesktopUpdateButtonHostLabel>;
    run: ReturnType<typeof useDesktopUpdates>["run"];
  };
}) {
  const {
    state,
    step,
    error,
    act,
    hostUpdate,
    view,
    providers,
    busy,
    onOpenProviderSettings,
    hostLabel,
    run,
  } = sectionState;
  return (
    <div className="flex min-w-0 flex-col gap-3 divide-y divide-border/60 [&>*:not(:first-child)]:pt-3">
      {state && step && (
        <div className="flex min-w-0 flex-col gap-3">
          <UpdateDetails state={state} step={step} />
          {error && <p className="text-xs break-words text-destructive">{error}</p>}
          {step !== "downloading" && step !== "installing" && (
            <Button
              size="sm"
              variant={state.phase === "error" ? "outline" : "default"}
              className="w-full"
              onClick={act}
            >
              {updateControl(state).label}
            </Button>
          )}
          {updateNote(state, step) && (
            <p className="-mt-1 text-center text-ui-2xs text-muted-foreground">
              {updateNote(state, step)}
            </p>
          )}
        </div>
      )}
      {hostUpdate && (
        <DesktopUpdateButtonSection sectionState={{ hostUpdate, hostLabel, state, run }} />
      )}
      {view && providers.length > 0 && (
        <ProviderUpdateSummary
          rows={providers}
          host={view.host.name}
          busy={busy}
          onOpenProviderSettings={onOpenProviderSettings}
        />
      )}
    </div>
  );
}

function DesktopUpdateButtonAnchor({
  sectionState,
}: {
  sectionState: {
    label: ReturnType<typeof deriveDesktopUpdateButtonLabel>;
    working: ReturnType<typeof deriveDesktopUpdateButtonWorking>;
    step: UpdateStep | null;
    touched: import("react").RefObject<boolean>;
    show: () => void;
    hide: () => void;
    open: boolean;
    act: () => void;
    state: ReturnType<typeof useDesktopUpdates>["state"];
    hostBusy: boolean;
    providersBusy: boolean;
  };
}) {
  const { label, working, step, touched, show, hide, open, act, state, hostBusy, providersBusy } =
    sectionState;
  return (
    <PopoverAnchor asChild>
      <Button
        variant="floating"
        size="floating"
        aria-label={label}
        aria-busy={working || undefined}
        aria-disabled={step === "downloading" || step === "installing" || undefined}
        onPointerDown={(event) => {
          touched.current = event.pointerType === "touch";
        }}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") show();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch") hide();
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show();
        }}
        onBlur={hide}
        onClick={() => {
          if (step && touched.current && !open) {
            touched.current = false;
            show();
            return;
          }
          act();
        }}
        data-update-trigger
      >
        {step === "downloading" ? (
          ["downloading", "downloading-changes"].includes(state?.downloadStage ?? "downloading") ? (
            <ProgressRing percent={state?.progress ?? 0} />
          ) : (
            <Spinner aria-hidden role="presentation" className="motion-reduce:animate-none" />
          )
        ) : hostBusy && typeof state?.hostUpdate?.progress === "number" ? (
          <ProgressRing percent={state.hostUpdate.progress} />
        ) : step === "installing" || hostBusy || (!step && providersBusy) ? (
          <Spinner aria-hidden role="presentation" className="motion-reduce:animate-none" />
        ) : step === "install" ? (
          <RotateCwIcon className="text-primary" />
        ) : (
          <ArrowDownIcon className="text-primary" />
        )}
      </Button>
    </PopoverAnchor>
  );
}

const UP_TO_DATE_MS = 4000;
/** A check the user asked for answers in the header for a moment, the way T3 Code's toast does. */
function UpToDate({ at }: { at: number }) {
  const [visible, setVisible] = useState(() => Date.now() - at < UP_TO_DATE_MS);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), UP_TO_DATE_MS - (Date.now() - at));
    return () => window.clearTimeout(timer);
  }, [at]);
  if (!visible) return null;
  return (
    <span
      role="status"
      className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground motion-safe:animate-in motion-safe:fade-in"
    >
      <CircleCheckIcon aria-hidden className="size-3.5 text-(--tot-settled)" />
      Tot is up to date
    </span>
  );
}
