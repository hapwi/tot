import { useRef, useState } from "react";
import { DownloadIcon, RotateCwIcon } from "lucide-react";
import type { UpdateState } from "../../../desktop/updates.ts";
import { updateStep, useDesktopUpdates, type UpdateStep } from "@/hooks/use-desktop-updates";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const labels: Record<UpdateStep, string> = {
  download: "Download update",
  release: "Open download",
  install: "Install and restart",
  downloading: "Downloading…",
};

export function updateTitle(state: UpdateState, step: UpdateStep) {
  if (state.phase === "error") return step === "install" ? "Restart failed" : "Download failed";
  if (step === "downloading") return "Downloading update";
  if (step === "install") return "Ready to install";
  return "Update available";
}

/** Plain text only: notes come from the release and are bounded and stripped before they reach here. */
export function UpdateDetails({ state, step }: { state: UpdateState; step: UpdateStep }) {
  const manual = state.mode !== "automatic";
  return (
    <div className="flex min-w-0 flex-col gap-2 text-left">
      <div className="text-sm font-medium">{updateTitle(state, step)}</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">Current</dt>
        <dd className="tabular-nums">v{state.currentVersion}</dd>
        <dt className="text-muted-foreground">New</dt>
        <dd className="tabular-nums">{state.version ? `v${state.version}` : "—"}</dd>
        <dt className="text-muted-foreground">Track</dt>
        <dd>Alpha</dd>
      </dl>
      {step === "downloading" && (
        <div
          role="progressbar"
          aria-label="Download progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.progress ?? 0}
          className="h-1 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width]"
            style={{ width: `${state.progress ?? 0}%` }}
          />
        </div>
      )}
      {state.phase === "error" && state.error && (
        <p className="text-xs break-words text-destructive">{state.error}</p>
      )}
      {state.notes && (
        <div className="flex flex-col gap-1">
          <div className="text-xs font-medium">What’s changed</div>
          <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-4 text-xs leading-5 text-muted-foreground">
            {state.notes.items.map((item, index) => (
              <li key={index} className="break-words">
                {item}
              </li>
            ))}
          </ul>
          {state.notes.more > 0 && (
            <div className="text-xs text-muted-foreground">
              {state.notes.more} more in the release notes.
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {manual
          ? `${state.manualReason ?? "This build is installed manually."} Remote hosts update separately.`
          : step === "install"
            ? "Restarting reopens Tot. Local hosting updates with this app; remote hosts stay unchanged."
            : "Your connection is kept. Remote hosts update separately."}
      </p>
    </div>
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

/**
 * Appears in the header only when the user can act. Hover or keyboard focus previews the update;
 * a tap on touch previews it first, so nothing downloads until the button is pressed deliberately.
 */
export function DesktopUpdateButton() {
  const { state, error, run } = useDesktopUpdates();
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const closing = useRef<number | undefined>(undefined);
  const step = updateStep(state);
  if (!state || !step) return null;
  const act = () => {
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
  const label = state.version ? `${labels[step]} ${state.version}` : labels[step];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Button
          variant="floating"
          size="floating"
          aria-label={label}
          aria-busy={step === "downloading" || undefined}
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
            if (touched.current && !open) {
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
            <ProgressRing percent={state.progress ?? 0} />
          ) : step === "install" ? (
            <RotateCwIcon />
          ) : (
            <DownloadIcon />
          )}
          <span
            aria-hidden
            className={cn(
              "absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary",
              step === "downloading" && "hidden",
            )}
          />
        </Button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        className="w-72"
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
        <UpdateDetails state={state} step={step} />
        {error && <p className="text-xs text-destructive">{error}</p>}
        {step !== "downloading" && (
          <Button size="sm" className="hidden pointer-coarse:inline-flex" onClick={act}>
            {labels[step]}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
