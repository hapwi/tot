import { useRef, useState } from "react";
import { CircleArrowDownIcon, RotateCwIcon } from "@/components/icons";
import type { UpdateState } from "../../../desktop/updates.ts";
import { updateStep, useDesktopUpdates, type UpdateStep } from "@/hooks/use-desktop-updates";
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

const labels: Record<UpdateStep, string> = {
  check: "Check for updates",
  download: "Download update",
  release: "Open download",
  install: "Install and restart",
  downloading: "Downloading…",
};

export function updateTitle(state: UpdateState, step: UpdateStep) {
  if (state.phase === "error" && step === "check") return "Check for updates";
  if (state.phase === "error") return step === "install" ? "Restart failed" : "Download failed";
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

/** Plain text only: notes come from the release and are bounded and stripped before they reach here. */
export function UpdateDetails({ state, step }: { state: UpdateState; step: UpdateStep }) {
  const manual = state.mode !== "automatic";
  const version = state.version ? `v${state.version}` : null;
  const progress = Math.round(state.progress ?? 0);
  const releases = state.releases ?? [{ version: state.version ?? "", notes: state.notes }];
  const transferring = ["downloading", "downloading-changes"].includes(
    state.downloadStage ?? "downloading",
  );
  return (
    <section
      aria-busy={step === "downloading" || undefined}
      aria-label="Tot update"
      className="flex min-w-0 flex-col gap-2 text-left"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium">{updateTitle(state, step)}</span>
          <span className="shrink-0 text-xs text-muted-foreground">Alpha</span>
        </div>
        {version && (
          <div className="text-base leading-tight font-semibold break-all tabular-nums">
            {version}
          </div>
        )}
        <div className="text-xs break-all text-muted-foreground tabular-nums">
          Installed v{state.currentVersion}
        </div>
      </div>
      {step === "downloading" && !transferring && (
        <div className="flex h-4 items-center gap-2 text-xs text-muted-foreground" role="status">
          <Spinner aria-hidden role="presentation" className="size-3 motion-reduce:animate-none" />
          <span>{updateTitle(state, step)}…</span>
        </div>
      )}
      {step === "downloading" && transferring && (
        <div className="flex items-center gap-2">
          <div
            role="progressbar"
            aria-label={updateTitle(state, step)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            className="h-1 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
              style={{ width: `${progress}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">{progress}%</span>
        </div>
      )}
      {state.phase === "error" && state.error && (
        <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs break-words text-destructive">
          {state.error}
        </p>
      )}
      {releases.map((release) => (
        <div key={release.version} className="flex flex-col gap-1">
          <div className="text-xs font-medium">
            {release.version ? `What’s new in v${release.version}` : "What’s new"}
          </div>
          {!release.notes && (
            <p className="text-xs text-muted-foreground">Release notes unavailable.</p>
          )}
          <ul className="list-disc space-y-1 pl-4 text-xs leading-snug break-words text-muted-foreground marker:text-muted-foreground/60">
            {release.notes?.items.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
          {release.notes && release.notes.more > 0 && (
            <div className="text-xs text-muted-foreground">
              +{release.notes.more} more in the release notes.
            </div>
          )}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        {manual
          ? `${state.manualReason ?? "This build is installed manually."} Remote hosts update separately.`
          : step === "install"
            ? "Restarting reopens Tot. Remote hosts stay unchanged."
            : "Remote hosts update separately."}
      </p>
    </section>
  );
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
  const { state, error, run } = useDesktopUpdates();
  const { snapshot, requested } = useProviders();
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const closing = useRef<number | undefined>(undefined);
  const step = state?.hostUpdate ? null : updateStep(state);
  const view = snapshot.phase === "ready" ? snapshot.view : null;
  const busy = (row: ProviderRow) =>
    updateActive(row) || requested.some((item) => item.instanceId === row.instanceId);
  const providers = view
    ? view.providers.filter((row) => (outdated(row) && !row.incompatible) || busy(row))
    : [];
  const providersBusy = providers.some(busy);
  const hostUpdate = state?.hostUpdate;
  if ((!state || !step) && !hostUpdate && providers.length === 0) return null;
  const act = () => {
    if (!step && hostUpdate) return setOpen(true);
    if (!step) return onOpenProviderSettings();
    if (step === "downloading") return;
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
  const providerLabel = providersBusy
    ? "Updating providers"
    : providers.length === 1
      ? `${providers[0]!.name} update available`
      : "Provider updates available";
  const appLabel =
    step && state
      ? `${step === "downloading" ? updateTitle(state, step) : labels[step]}${state.version ? ` ${state.version}` : ""}`
      : "";
  const hostLabel = hostUpdate
    ? hostUpdate.phase === "available"
      ? "Tot update available"
      : hostUpdate.phase === "waiting"
        ? "Updating Tot"
        : "Tot update needs attention"
    : "";
  const label = [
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
  const hostBusy = hostUpdate?.phase === "waiting";
  const working = step === "downloading" || (!step && providersBusy) || hostBusy;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Button
          variant="floating"
          size="floating"
          aria-label={label}
          aria-busy={working || undefined}
          aria-disabled={step === "downloading" || undefined}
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
          className="relative"
        >
          {step === "downloading" ? (
            ["downloading", "downloading-changes"].includes(
              state?.downloadStage ?? "downloading",
            ) ? (
              <ProgressRing percent={state?.progress ?? 0} />
            ) : (
              <Spinner aria-hidden role="presentation" className="motion-reduce:animate-none" />
            )
          ) : hostBusy || (!step && providersBusy) ? (
            <Spinner aria-hidden role="presentation" className="motion-reduce:animate-none" />
          ) : step === "install" ? (
            <RotateCwIcon />
          ) : (
            <CircleArrowDownIcon />
          )}
          <span
            aria-hidden
            className={cn(
              "absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary",
              working && "hidden",
            )}
          />
        </Button>
      </PopoverAnchor>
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
        <div className="flex min-w-0 flex-col gap-3 divide-y divide-border/60 [&>*:not(:first-child)]:pt-3">
          {state && step && (
            <div className="flex min-w-0 flex-col gap-2">
              <UpdateDetails state={state} step={step} />
              {error && <p className="text-xs break-words text-destructive">{error}</p>}
              {step !== "downloading" && (
                <Button size="sm" className="hidden pointer-coarse:inline-flex" onClick={act}>
                  {labels[step]}
                </Button>
              )}
            </div>
          )}
          {hostUpdate && (
            <section
              aria-label="Tot update"
              aria-busy={hostUpdate.phase === "waiting" || undefined}
              className="flex flex-col gap-1 text-left"
              role="status"
            >
              <span className="text-sm font-medium">{hostLabel}</span>
              <span className="text-xs text-muted-foreground">v{hostUpdate.version}</span>
              <p
                className={cn(
                  "text-xs break-words",
                  hostUpdate.phase === "error" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {hostUpdate.reason}{" "}
                {hostUpdate.phase === "waiting" &&
                  "You can keep using Tot; it will retry automatically."}
              </p>
              {hostUpdate.phase !== "waiting" && (
                <Button variant="outline" size="sm" onClick={() => void run("host")}>
                  {hostUpdate.phase === "error" ? "Retry Tot update" : "Update Tot"}
                </Button>
              )}
            </section>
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
      </PopoverContent>
    </Popover>
  );
}
