// Tot's managed task list opens from the header; the composer row keeps only background activity.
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
} from "@/components/icons";

import type { WorkSummaryItem, WorkSummaryState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/components/preferences";
import { ProjectFavicon } from "@/components/agent-task";
import { activityTitle } from "@/lib/chat/background-activity";
import { useNow } from "@/state/clock";
import {
  taskFinished,
  taskVisible,
  taskWorking,
  taskReference,
  taskListStatus,
} from "@/lib/task-presentation";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { closeWorkSummary, toggleWorkSummary, useUiState } from "@/state/ui-store";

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
  const count = (state: WorkSummaryState) =>
    items.filter((item) => taskListStatus(item).state === state).length;
  const parts = [
    [count("needs-input"), "needs you", "need you"],
    [items.filter(taskWorking).length, "working", "working"],
    [count("ready-to-test"), "to test", "to test"],
    [
      count("blocked") + count("budget-wait") + count("failed"),
      "needs attention",
      "need attention",
    ],
  ]
    .filter(([n]) => n)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const open = items.filter((item) => !finished(item)).length;
  return parts.length ? parts.join(" · ") : open ? `${open} open` : "All finished";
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

/** One readable title, project and gate badge. Full evidence remains in task details. */
function Row({ item, showStatus = true }: { item: WorkSummaryItem; showStatus?: boolean }) {
  const status = taskListStatus(item);
  const title = activityTitle(
    item.title,
    item.project ? { id: item.projectId ?? "", title: item.project } : undefined,
  );
  const context = [item.title, item.project, item.reason, item.next].filter(Boolean).join("\n");
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          window.dispatchEvent(
            new CustomEvent("tot-task-reference", { detail: taskReference(item) }),
          );
          closeWorkSummary();
        }}
        onPointerDown={preserveEditorFocus}
        title={context}
        aria-label={`${item.title}${item.project ? `, ${item.project}` : ""}, ${status.label}. Attach task to draft`}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <StateMark state={status.state} className="mt-0.5 size-4" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              "min-w-0 text-ui leading-5 [overflow-wrap:anywhere]",
              finished(item) ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {title}
          </span>
          {item.current && taskWorking(item) && (
            <span className="truncate text-ui-xs text-foreground/70" title={item.current}>
              Now: {item.current}
            </span>
          )}
          <span className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
            <RowProject item={item} />
            {/* Plain classes: cn would read the custom text-ui size as a color and drop it. */}
            {showStatus && (
              <span className={`shrink-0 text-ui-2xs leading-4 ${stateTone[status.state]}`}>
                {status.label}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

// The heading already names the state where a group holds one kind; its rows omit the repeat.
const GROUPS: { label: string; states: WorkSummaryState[]; status: boolean }[] = [
  { label: "Needs you", states: ["needs-input", "blocked", "budget-wait", "failed"], status: true },
  { label: "Working", states: ["working", "checking"], status: false },
  { label: "To review", states: ["ready-to-test"], status: false },
  { label: "Up next", states: ["queued", "partial", "held"], status: true },
];
const groupOf = (item: WorkSummaryItem) => {
  const state = taskWorking(item) ? "working" : taskListStatus(item).state;
  return GROUPS.findIndex((group) => group.states.includes(state));
};

/** Tot's to-do list in the header: what it is working on, what needs you and what is next. */
export function TasksMenu() {
  const allItems = useWorkSummary();
  const now = useNow(15_000);
  const items = allItems.filter((item) => taskVisible(item, now));
  const open = useUiState((state) => state.workSummaryOpen);
  const [showFinished, setShowFinished] = useState(false);
  const active = items.filter((item) => !finished(item)),
    done = items.filter(finished);
  if (!items.length) return null;
  const groups = GROUPS.map((group, index) => ({
    ...group,
    items: active.filter((item) => Math.max(0, groupOf(item)) === index),
  })).filter((group) => group.items.length);
  const needsYou = groups[0]?.label === "Needs you";
  return (
    <Popover open={open} onOpenChange={(next) => next !== open && toggleWorkSummary()}>
      <PopoverTrigger asChild>
        <Button
          variant="floating"
          className="pointer-events-auto relative h-7 gap-1.5 rounded-[min(var(--radius-md),12px)] px-2 text-ui-xs font-medium"
          aria-label={`Tasks: ${headline(items)}`}
          title={headline(items)}
          onPointerDown={preserveEditorFocus}
        >
          <ListChecksIcon aria-hidden className="size-4" />
          {active.length > 0 && <span className="tabular-nums">{active.length}</span>}
          {needsYou && (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-(--tot-waiting) ring-2 ring-background"
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        aria-label="Tasks"
        className="w-[min(22rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
      >
        <div className="flex h-10 items-center gap-1.5 border-b border-border px-3">
          <span className="text-sm font-medium">Tasks</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{headline(items)}</span>
        </div>
        <div className="max-h-[min(28rem,calc(var(--tot-viewport-height,100svh)-8rem))] overflow-y-auto overscroll-contain">
          {groups.map((group) => (
            <section key={group.label} aria-label={group.label} className="p-1">
              <h3 className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
                {group.label}
              </h3>
              <ul className="flex flex-col gap-px">
                {group.items.map((item) => (
                  <Row key={item.id} item={item} showStatus={group.status} />
                ))}
              </ul>
            </section>
          ))}
          {!active.length && (
            <p className="px-3 py-5 text-center text-ui-xs text-muted-foreground">No open tasks.</p>
          )}
        </div>
        {done.length > 0 && (
          <div className="border-t border-border p-1">
            <button
              type="button"
              aria-expanded={showFinished}
              onClick={() => setShowFinished((value) => !value)}
              onPointerDown={preserveEditorFocus}
              className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-ui-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
            >
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3.5 transition-transform motion-reduce:transition-none",
                  !showFinished && "-rotate-90",
                )}
              />
              <span className="flex-1 text-left">Finished</span>
              <span className="tabular-nums">{done.length}</span>
            </button>
            {showFinished && (
              <ul className="flex max-h-60 flex-col gap-px overflow-y-auto">
                {done.map((item) => (
                  <Row key={item.id} item={item} />
                ))}
              </ul>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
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
