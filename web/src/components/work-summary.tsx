// The composer row shows background activity from live threads. Task history opens from links.
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleXIcon,
  Loader2Icon,
  PackageCheckIcon,
  CirclePauseIcon,
  MessageCircleQuestionIcon,
} from "@/components/icons";

import { getJson, type WorkSummaryItem, type WorkSummaryState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/components/preferences";

/**
 * An older task link, read once from saved history. It names the project threads that owned the
 * work; nothing here follows live task state.
 */
export function useTaskDetail(id: string) {
  const [saved, setSaved] = useState<{
    id: string;
    task: WorkSummaryItem | null;
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!id) return;
    let disposed = false;
    getJson<{ items: WorkSummaryItem[] }>(`/api/tasks?taskId=${encodeURIComponent(id)}`)
      .then((data) => {
        if (!disposed) setSaved({ id, task: data.items[0] ?? null });
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setSaved({
            id,
            task: null,
            error: reason instanceof Error ? reason.message : "Saved work unavailable.",
          });
      });
    return () => {
      disposed = true;
    };
  }, [id]);
  return {
    task: saved?.id === id ? saved.task : null,
    loading: saved?.id !== id,
    error: saved?.id === id ? saved.error : undefined,
  };
}

export const stateTone: Record<WorkSummaryState, string> = {
  "needs-input": "text-(--tot-waiting)",
  blocked: "text-(--tot-waiting)",
  "budget-wait": "text-(--tot-waiting)",
  failed: "text-destructive",
  "ready-to-test": "text-(--tot-settled)",
  done: "text-(--tot-settled)",
  shipped: "text-(--tot-settled)",
  working: "text-primary",
  checking: "text-primary",
  queued: "text-muted-foreground",
  partial: "text-muted-foreground",
  held: "text-muted-foreground",
};

export function StateMark({
  state,
  className = "size-3.5",
  working = state === "working",
}: {
  state: WorkSummaryState;
  className?: string;
  working?: boolean;
}) {
  const { animate } = usePreferences();
  const icon = cn("shrink-0", className, stateTone[state]);
  if ((state === "working" || state === "checking") && working)
    return (
      <Loader2Icon
        aria-hidden
        className={cn(icon, animate && "animate-spin motion-reduce:animate-none")}
      />
    );
  if (state === "needs-input") return <MessageCircleQuestionIcon aria-hidden className={icon} />;
  if (state === "blocked" || state === "budget-wait")
    return <CircleAlertIcon aria-hidden className={icon} />;
  if (state === "failed") return <CircleXIcon aria-hidden className={icon} />;
  if (state === "ready-to-test" || state === "done")
    return <CircleCheckIcon aria-hidden className={icon} />;
  if (state === "shipped") return <PackageCheckIcon aria-hidden className={icon} />;
  if (state === "held") return <CirclePauseIcon aria-hidden className={icon} />;
  if (state === "partial") return <CircleDotDashedIcon aria-hidden className={icon} />;
  return <CircleDashedIcon aria-hidden className={icon} />;
}

/** Quiet activity line outside the composer, with direct access to project work. */
export function WorkSummary({ children }: { children?: ReactNode }) {
  const drag = useRef<{ pointerId: number; x: number; scrollLeft: number; moved: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (event.type === "pointercancel") suppressClick.current = false;
    drag.current = null;
    setDragging(false);
  };
  return (
    <section
      aria-label="Background activity"
      data-slot="work-summary"
      // Keep the same footprint when empty so activity never moves the message viewport.
      className="tot-activity-dock pointer-events-auto mx-1 grid shrink-0 text-xs"
    >
      <div className="min-h-0 overflow-hidden">
        {/* Drag suppression ignores keyboard clicks (detail === 0); children remain the controls. */}
        {/* react-doctor-disable-next-line react-doctor/click-events-have-key-events */}
        <div
          data-slot="composer-activity-row"
          data-dragging={dragging || undefined}
          onPointerDownCapture={(event) => {
            suppressClick.current = false;
            if (
              event.pointerType !== "mouse" ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            )
              return;
            if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
            drag.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              scrollLeft: event.currentTarget.scrollLeft,
              moved: false,
            };
          }}
          onPointerMoveCapture={(event) => {
            const current = drag.current;
            if (!current || current.pointerId !== event.pointerId) return;
            if (!(event.buttons & 1)) {
              finishDrag(event);
              return;
            }
            const distance = event.clientX - current.x;
            if (!current.moved) {
              if (Math.abs(distance) < 5) return;
              current.moved = true;
              suppressClick.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragging(true);
            }
            event.preventDefault();
            event.currentTarget.scrollLeft = current.scrollLeft - distance;
          }}
          onPointerUpCapture={finishDrag}
          onPointerCancelCapture={finishDrag}
          onLostPointerCapture={finishDrag}
          onClickCapture={(event) => {
            if (!suppressClick.current) return;
            suppressClick.current = false;
            if (event.detail === 0) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onDragStart={(event) => event.preventDefault()}
          className="flex h-8 min-w-0 cursor-grab flex-nowrap items-center gap-1.5 overflow-x-auto overflow-y-hidden py-0.5 overscroll-x-contain select-none data-[dragging=true]:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {children}
        </div>
      </div>
    </section>
  );
}
