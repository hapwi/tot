import { ImageIcon, CheckIcon, TriangleAlertIcon } from "@/components/icons";
import { usePreferences } from "@/components/preferences";
import type { ImageGenerationState } from "@/lib/chat/image-generation";

const LABELS = {
  pending: "Preparing image",
  running: "Creating image",
  completed: "Image generated",
  failed: "Image generation failed",
  cancelled: "Image generation stopped",
};

/** Presentation only; receives confirmed tool state and never reads the image prompt or output.
 * `personaName` names the project bot or persona doing the work; Tot's own work has none.
 */
export function ImageGenerationCard({
  state,
  personaName,
  animate = false,
}: {
  state: ImageGenerationState;
  personaName?: string;
  animate?: boolean;
}) {
  const active = state.status === "pending" || state.status === "running";
  const sender = personaName?.trim() || "Tot";
  if (!active)
    return (
      <div
        role="status"
        aria-live="polite"
        data-slot="image-generation"
        data-state={state.status}
        className="flex items-center gap-2 py-2 text-xs text-muted-foreground"
      >
        {state.status === "completed" ? (
          <CheckIcon aria-hidden className="size-4 text-(--tot-settled)" />
        ) : state.status === "failed" ? (
          <TriangleAlertIcon aria-hidden className="size-4 text-destructive" />
        ) : (
          <ImageIcon aria-hidden className="size-4" />
        )}
        <span>
          {LABELS[state.status]} · <span data-slot="image-generation-sender">{sender}</span>
        </span>
      </div>
    );
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy
      data-slot="image-generation"
      data-state={state.status}
      data-motion={animate ? "on" : "off"}
      className="tot-image-generation-preview relative my-2 flex h-24 w-full max-w-sm items-center gap-3 overflow-hidden rounded-xl border border-border bg-muted/40 px-4"
    >
      <ImageIcon aria-hidden className="size-6 shrink-0 text-muted-foreground/60" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-foreground">{LABELS[state.status]}</span>
        <span data-slot="image-generation-sender" className="truncate text-xs text-muted-foreground">
          {sender}
        </span>
      </span>
      <span aria-hidden className="tot-image-generation-sweep pointer-events-none absolute inset-0" />
    </div>
  );
}

export function ImageGeneration({
  state,
  personaName,
}: {
  state: ImageGenerationState;
  personaName?: string;
}) {
  const { animate } = usePreferences();
  return <ImageGenerationCard state={state} personaName={personaName} animate={animate} />;
}
