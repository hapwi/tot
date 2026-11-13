import { ImageIcon, CheckIcon, TriangleAlertIcon } from "@/components/icons";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { usePreferences } from "@/components/preferences";
import type { ImageGenerationState } from "@/lib/chat/image-generation";

const LABELS = {
  pending: "Preparing image",
  running: "Creating image",
  completed: "Image generated",
  failed: "Image generation failed",
  cancelled: "Image generation stopped",
};

/** Presentation only; receives confirmed tool state and never reads the image prompt or output. */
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
          {LABELS[state.status]}
          {personaName ? ` · ${personaName}` : ""}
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
      className="my-2 max-w-sm"
    >
      <Card size="sm">
        <CardHeader>
          <CardTitle>{LABELS[state.status]}</CardTitle>
          {personaName && <CardDescription>{personaName}</CardDescription>}
        </CardHeader>
        <CardContent>
          <div
            aria-hidden
            data-motion={animate ? "on" : "off"}
            className="tot-image-generation-preview relative flex h-24 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40"
          >
            <ImageIcon className="size-8 text-muted-foreground/60" />
            <span className="tot-image-generation-sweep absolute inset-0" />
          </div>
        </CardContent>
      </Card>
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
