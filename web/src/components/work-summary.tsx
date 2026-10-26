// Compact task access shares the composer's utility row with background activity.
import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleXIcon,
  Loader2Icon,
  PackageCheckIcon,
  CirclePauseIcon,
  ListChecksIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";

import type { WorkSummaryItem, WorkSummaryState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/components/preferences";
import { ProjectFavicon } from "@/components/agent-task";
import { ProviderIcon } from "@/components/provider-icon";
import { useNow } from "@/state/clock";
import {
  taskFinished,
  taskVisible,
  taskWorking,
  taskBlocked,
  taskStatus,
  taskReference,
} from "@/lib/task-presentation";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { toggleWorkSummary, useUiState } from "@/state/ui-store";

const NO_ITEMS: WorkSummaryItem[] = [];
const finished = taskFinished;

export const useWorkSummary = () =>
  useStoreSelector((state) => state.meta?.workSummary?.items ?? NO_ITEMS);

const stateTone: Record<WorkSummaryState, string> = {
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
}: {
  state: WorkSummaryState;
  className?: string;
}) {
  const { animate } = usePreferences();
  const icon = cn("shrink-0", className, stateTone[state]);
  if (state === "working" || state === "checking")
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

function headline(items: WorkSummaryItem[]) {
  const count = (state: WorkSummaryState) => items.filter((item) => item.state === state).length;
  const parts = [
    [count("needs-input"), "needs you", "need you"],
    [items.filter(taskWorking).length, "working", "working"],
    [count("ready-to-test"), "to test", "to test"],
    [items.filter(taskBlocked).length + count("failed"), "blocked", "blocked"],
  ]
    .filter(([n]) => n)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const open = items.filter((item) => !finished(item)).length;
  return parts.length ? parts.join(" · ") : open ? `${open} open` : "All finished";
}

function RowState({ item }: { item: WorkSummaryItem }) {
  const status = taskStatus(item);
  return (
    <span className="flex h-5 justify-center">
      <span className="flex items-center gap-1">
        <StateMark state={status} />
        {taskWorking(item) && !["working", "checking"].includes(status) && (
          <StateMark state="working" className="size-3" />
        )}
      </span>
    </span>
  );
}

function RowProviders({ threads }: { threads: WorkSummaryItem["threads"] }) {
  const providers = [
    ...new Map(
      threads.flatMap((thread) =>
        thread.provider ? [[thread.provider.instanceId, thread.provider] as const] : [],
      ),
    ).values(),
  ];
  if (!providers.length) return null;
  return (
    <span
      className="flex shrink-0 items-center gap-1"
      title={providers.map((p) => p.name).join(", ")}
    >
      {providers.map((provider) => (
        <ProviderIcon
          key={provider.instanceId}
          driverKind={provider.driverKind}
          label={provider.name}
          className="size-3.5"
        />
      ))}
    </span>
  );
}

function RowProject({ item }: { item: WorkSummaryItem }) {
  const projects = useDiscoveryProjects();
  if (!item.project) return null;
  const project = item.projectId
    ? projects.find((entry) => entry.id === item.projectId)
    : undefined;
  return (
    <span className="flex min-w-0 max-w-32 shrink items-center gap-1.5">
      <ProjectFavicon project={project} className="size-3.5" />
      <span className="truncate">{item.project}</span>
    </span>
  );
}

const attentionStates = new Set(["needs-input", "blocked", "budget-wait", "failed"]);

/**
 * Task titles and statuses wrap when needed. Project, providers and one reason, next step or
 * progress snippet share a quiet secondary line.
 */
function Row({ item }: { item: WorkSummaryItem }) {
  const done = finished(item);
  const needsLook = attentionStates.has(item.state) || item.state === "held";
  const detail = done
    ? null
    : needsLook
      ? (item.reason ?? item.next ?? null)
      : (item.activity ?? item.progress ?? item.next ?? null);
  const tone = attentionStates.has(item.state)
    ? cn("font-medium", stateTone[item.state])
    : "text-muted-foreground";
  const context = [item.title, item.project, detail, item.asked ? `You asked: ${item.asked}` : null]
    .filter(Boolean)
    .join("\n");
  return (
    <li>
      <button
        type="button"
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent("tot-task-reference", { detail: taskReference(item) }),
          )
        }
        onPointerDown={preserveEditorFocus}
        title={context}
        aria-label={`${item.title}${item.project ? `, ${item.project}` : ""}, ${item.label}${taskWorking(item) ? ", working" : ""}${detail ? `. ${detail}` : ""}. Attach task to draft`}
        className="grid min-h-11 w-full min-w-0 grid-cols-[minmax(1.25rem,auto)_minmax(0,1fr)] items-start gap-x-2.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <RowState item={item} />
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span
              className={cn(
                "min-w-0 flex-1 basis-40 text-[0.8125rem] leading-5 [overflow-wrap:anywhere]",
                done ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {item.title}
            </span>
            <span className={cn("max-w-full leading-5 [overflow-wrap:anywhere]", tone)}>
              {item.label}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-x-2 leading-4 text-muted-foreground">
            <RowProject item={item} />
            <RowProviders threads={item.threads} />
            {detail && (
              <>
                {(item.project || item.threads.length > 0) && <span aria-hidden>·</span>}
                <span className="min-w-0 flex-1 truncate">{detail}</span>
              </>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

/** A compact task card opens the existing list. Background cards share its row. */
export function WorkSummary({ children }: { children?: ReactNode }) {
  const drag = useRef<{ pointerId: number; x: number; scrollLeft: number; moved: boolean } | null>(null);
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
  const allItems = useWorkSummary();
  const now = useNow(15_000);
  const items = allItems.filter((item) => taskVisible(item, now));
  const open = useUiState((state) => state.workSummaryOpen);
  const [showFinished, setShowFinished] = useState(false);
  const active = items.filter((item) => !finished(item)),
    done = items.filter(finished);
  return (
    <section
      aria-label="Tasks"
      data-slot="work-summary"
      className="pointer-events-auto mx-3 mb-1.5 flex shrink-0 flex-col gap-1.5 text-xs sm:mx-5"
    >
      <div
        data-slot="composer-activity-row"
        data-dragging={dragging || undefined}
        onPointerDownCapture={(event) => {
          suppressClick.current = false;
          if (event.pointerType !== "mouse" || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
          drag.current = { pointerId: event.pointerId, x: event.clientX, scrollLeft: event.currentTarget.scrollLeft, moved: false };
        }}
        onPointerMoveCapture={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          if (!(event.buttons & 1)) { finishDrag(event); return; }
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
        className="flex min-h-7 min-w-0 cursor-grab flex-nowrap items-center gap-1.5 overflow-x-auto overflow-y-hidden py-0.5 overscroll-x-contain select-none data-[dragging=true]:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls="work-summary-rows"
            onClick={toggleWorkSummary}
            onPointerDown={preserveEditorFocus}
            aria-label={`Tasks: ${headline(items)}. ${open ? "Hide" : "Show"} list`}
            title={headline(items)}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-(--tot-composer-surface) px-2.5 text-[11px] text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
          >
            <ListChecksIcon aria-hidden className="size-3.5 shrink-0" />
            <span>Tasks</span>
            <span className="text-muted-foreground tabular-nums">
              {active.length || done.length}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 text-muted-foreground transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </button>
        )}
        {children}
      </div>
      <div
        id="work-summary-rows"
        hidden={!open || !items.length}
        className="max-h-[clamp(4.5rem,calc(var(--tot-viewport-height,100svh)*0.3),16rem)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-(--tot-composer-surface) p-1"
      >
        {open && items.length > 0 && (
          <ul className="flex flex-col pb-0.5">
            {active.map((item) => (
              <Row key={item.id} item={item} />
            ))}
            {done.length > 0 && (
              <li>
                <button
                  type="button"
                  aria-expanded={showFinished}
                  onClick={() => setShowFinished((value) => !value)}
                  onPointerDown={preserveEditorFocus}
                  className="flex h-7 w-full items-center gap-1 rounded-md pl-2 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
                >
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3 transition-transform motion-reduce:transition-none",
                      !showFinished && "-rotate-90",
                    )}
                  />
                  {done.length} finished
                </button>
              </li>
            )}
            {showFinished && done.map((item) => <Row key={item.id} item={item} />)}
          </ul>
        )}
      </div>
    </section>
  );
}
