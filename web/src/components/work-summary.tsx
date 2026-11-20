// Tot's managed task list opens from the header; the composer row keeps only background activity.
import { useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  PlusIcon,
  PanelRightOpenIcon,
  XIcon,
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

import {
  getJson,
  post,
  type RoutinesResponse,
  type WorkSummaryItem,
  type WorkSummaryState,
} from "@/lib/api";
import { LocalNavigationContext } from "@/lib/local-navigation";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
} from "@/components/ui/empty";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ScheduledTasks } from "@/components/tasks-scheduled";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/components/preferences";
import { ProjectFavicon } from "@/components/agent-task";
import { activityTitle } from "@/lib/chat/background-activity";
import {
  taskFinished,
  taskWorking,
  taskReference,
  taskListStatus,
  taskTab,
  taskInList,
} from "@/lib/task-presentation";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { closeWorkSummary, setWorkSummaryOpen, useUiState } from "@/state/ui-store";

const NO_ITEMS: WorkSummaryItem[] = [];
const finished = taskFinished;

export const useWorkSummary = () =>
  useStoreSelector((state) => state.meta?.workSummary?.items ?? NO_ITEMS);

/** Historical tasks are loaded on demand; they never expand the live conversation feed. */
export function useTaskDetail(id: string) {
  const live = useWorkSummary().find((item) => item.id === id || item.workIds.includes(id));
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
            error: reason instanceof Error ? reason.message : "Saved task unavailable.",
          });
      });
    return () => {
      disposed = true;
    };
  }, [id, live?.updatedAt]);
  return {
    task: live
      ? {
          ...live,
          ...(saved?.id === id && saved.task
            ? { result: saved.task.result, resultSummaries: saved.task.resultSummaries }
            : {}),
        }
      : saved?.id === id
        ? saved.task
        : null,
    loading: !live && saved?.id !== id,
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

function headline(items: WorkSummaryItem[]) {
  const count = (state: WorkSummaryState) =>
    items.filter((item) => taskListStatus(item).state === state).length;
  const parts = [
    [count("needs-input"), "needs you", "need you"],
    [
      items.filter((item) => taskWorking(item) && item.state !== "queued").length,
      "working",
      "working",
    ],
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
function Row({
  item,
  onAttach,
  showStatus = true,
  onClear,
}: {
  item: WorkSummaryItem;
  onAttach: (task: WorkSummaryItem) => void;
  showStatus?: boolean;
  /** Finished rows: hide this task from the list. */
  onClear?: () => void;
}) {
  const navigation = useContext(LocalNavigationContext);
  const status = taskListStatus(item);
  const title = activityTitle(
    item.title,
    item.project ? { id: item.projectId ?? "", title: item.project } : undefined,
  );
  const context = [item.title, item.project, item.reason, item.next].filter(Boolean).join("\n");
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onAttach(item)}
        onPointerDown={preserveEditorFocus}
        title={`Add to chat\n${context}`}
        aria-label={`${item.title}${item.project ? `, ${item.project}` : ""}, ${status.label}. Add to chat`}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <StateMark state={status.state} working={taskWorking(item)} className="mt-0.5 size-4" />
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
          {!taskWorking(item) && (item.review?.needs || item.reason || item.next) && (
            <span className="line-clamp-2 text-ui-xs text-muted-foreground">
              {item.review?.needs || item.reason || item.next}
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
      {navigation && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          aria-label={`Open ${item.title} in work area`}
          title="Open in work area"
          onClick={() => {
            closeWorkSummary();
            navigation.work(item.id);
          }}
        >
          <PanelRightOpenIcon aria-hidden />
        </Button>
      )}
      {onClear && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Clear ${item.title} from Done`}
          title="Clear from Done"
          onPointerDown={preserveEditorFocus}
          onClick={onClear}
          className="shrink-0 text-muted-foreground opacity-60 hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [li:hover>&]:opacity-100"
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

// A section names only actual work or a concrete unfinished gate.
const GROUPS: { label: string; states: WorkSummaryState[]; status: boolean }[] = [
  { label: "Needs you", states: ["needs-input"], status: true },
  { label: "Needs attention", states: ["blocked", "budget-wait", "failed"], status: true },
  { label: "Working", states: ["working", "checking"], status: false },
  { label: "To review", states: ["ready-to-test"], status: false },
  { label: "To finish", states: ["partial"], status: true },
  { label: "Up next", states: ["queued"], status: true },
];
const TASK_TABS = ["Active", "Up next", "Done", "Scheduled"] as const;

/** A tab names its count only when there is something in it; four zeros read as noise. */
function TabCount({ value }: { value: number | null }) {
  if (value === 0) return null;
  return (
    <span className="min-w-4 text-center text-ui-xs text-muted-foreground tabular-nums">
      {value ?? "…"}
    </span>
  );
}
const TAB_EMPTY = {
  Active: {
    title: "All clear",
    description: "Nothing is running or waiting for you.",
  },
  "Up next": {
    title: "Nothing queued",
    description: "Accepted tasks waiting to start.",
  },
  Done: {
    title: "Nothing finished recently",
    description: "Finished tasks appear here.",
  },
};
function TaskTabEmpty({ tab, onAdd }: { tab: keyof typeof TAB_EMPTY; onAdd: () => void }) {
  const copy = TAB_EMPTY[tab];
  const Icon =
    tab === "Done" ? CircleCheckIcon : tab === "Active" ? ListChecksIcon : CirclePauseIcon;
  return (
    <Empty className="h-full min-h-56 gap-4 border-0 p-6">
      <EmptyHeader className="gap-1.5">
        <EmptyMedia variant="icon" className="mb-1 size-10 rounded-xl text-muted-foreground">
          <Icon aria-hidden className="size-4" />
        </EmptyMedia>
        <EmptyTitle className="text-sm">{copy.title}</EmptyTitle>
        <EmptyDescription className="max-w-72 text-ui">{copy.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="secondary" size="sm" onClick={onAdd}>
          <PlusIcon aria-hidden />
          Add a task
        </Button>
      </EmptyContent>
    </Empty>
  );
}
export function TasksMenu() {
  const live = useWorkSummary();
  const open = useUiState((state) => state.workSummaryOpen);
  const [tab, setTab] = useState("Active");
  const [routines, setRoutines] = useState<RoutinesResponse | null>(null);
  const [routineError, setRoutineError] = useState<string | null>(null);
  // Tasks already arrive in the live app snapshot. Opening this menu never loads historical rows.
  const items = live.filter(taskInList);
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    getJson<RoutinesResponse>("/api/routines?includeHistory=1")
      .then((data) => {
        if (!disposed) {
          setRoutines(data);
          setRoutineError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setRoutineError(reason instanceof Error ? reason.message : "Could not load routines.");
      });
    return () => {
      disposed = true;
    };
  }, [open]);
  // Recently finished work, until cleared. Clearing hides history only; it changes no work.
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [clearError, setClearError] = useState<string | null>(null);
  const done = live
    .filter(
      (item) =>
        taskFinished(item) &&
        !item.dismissedAt &&
        !cleared.has(item.id) &&
        taskTab(item) === "History",
    )
    .sort((a, b) =>
      (b.finishedAt || b.updatedAt || "").localeCompare(a.finishedAt || a.updatedAt || ""),
    );
  const clear = (ids: string[], taskId?: string) => {
    setClearError(null);
    setCleared((current) => new Set([...current, ...ids]));
    post("/api/tasks/history", taskId ? { taskId } : {}).catch((reason: unknown) => {
      setCleared((current) => new Set([...current].filter((id) => !ids.includes(id))));
      setClearError(reason instanceof Error ? reason.message : "Could not clear finished tasks.");
    });
  };
  const selected = items.filter((item) => taskTab(item) === tab);
  const groups = GROUPS.filter((group) =>
    tab === "Active" ? group.label !== "Up next" : group.label === "Up next",
  )
    .map((group) => ({
      ...group,
      items: selected.filter((item) => group.states.includes(taskListStatus(item).state)),
    }))
    .filter((group) => group.items.length);
  const needsYou = items.some((item) => item.state === "needs-input");
  const attaching = useRef(false);
  const attach = (item: WorkSummaryItem) => {
    attaching.current = true;
    closeWorkSummary();
    window.dispatchEvent(new CustomEvent("tot-task-reference", { detail: taskReference(item) }));
  };
  const addTask = () => {
    closeWorkSummary();
    window.dispatchEvent(
      new CustomEvent("tot-compose", {
        detail: tab === "Scheduled" ? "Set up a routine that " : "I'd like you to ",
      }),
    );
  };
  return (
    <Popover open={open} onOpenChange={setWorkSummaryOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="floating"
              className="pointer-events-auto relative h-7 gap-1.5 rounded-[min(var(--radius-md),12px)] px-2 text-ui-xs font-medium"
              aria-label={`Tasks: ${items.length ? headline(items) : "Nothing active or queued"}`}
              onPointerDown={preserveEditorFocus}
            >
              <ListChecksIcon aria-hidden className="size-4" />
              {items.length > 0 && <span className="tabular-nums">{items.length}</span>}
              {needsYou && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-(--tot-waiting) ring-2 ring-background"
                />
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>
          Tasks
          {items.length > 0 && <span className="text-muted-foreground"> · {headline(items)}</span>}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        collisionPadding={12}
        aria-label="Tasks"
        className="w-[min(32rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
        onCloseAutoFocus={(event) => {
          if (attaching.current) event.preventDefault();
          attaching.current = false;
        }}
        // Focus the panel, not its first tab, so opening never outlines a control. Keyboard users
        // still start inside it and Tab reaches the tabs.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.target as HTMLElement | null)?.focus({ preventScroll: true });
        }}
      >
        <div className="flex h-14 items-center gap-2 px-4">
          <span className="flex-1 text-base font-medium">Tasks</span>
          <Button variant="ghost" size="icon-sm" aria-label="Add a task" onClick={addTask}>
            <PlusIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close tasks"
            onClick={closeWorkSummary}
          >
            <XIcon />
          </Button>
        </div>
        <Tabs value={tab} onValueChange={setTab} className="gap-0">
          <TabsList
            className="mx-3 mb-3 grid h-9 w-auto grid-cols-4 gap-1 bg-transparent p-0"
            aria-label="Task status"
          >
            {TASK_TABS.map((name) => (
              <TabsTrigger
                key={name}
                value={name}
                className="min-w-0 gap-1.5 px-2 text-ui data-[state=active]:border-transparent data-[state=active]:bg-muted data-[state=active]:text-foreground data-active:shadow-none"
              >
                {name}
                <TabCount
                  value={
                    name === "Scheduled"
                      ? (routines?.routines.length ?? null)
                      : name === "Done"
                        ? done.length
                        : items.filter((item) => taskTab(item) === name).length
                  }
                />
              </TabsTrigger>
            ))}
          </TabsList>
          {(["Active", "Up next"] as const).map((name) => (
            <TabsContent
              key={name}
              value={name}
              className="m-0 h-[min(30rem,calc(var(--tot-viewport-height,100svh)-12rem))] min-h-48 flex-none overflow-y-auto overscroll-contain px-2 pb-3"
            >
              {groups.map((group) => (
                <section key={group.label} aria-label={group.label} className="mb-2">
                  <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                    {group.label}
                  </h3>
                  <ul>
                    {group.items.map((item) => (
                      <Row key={item.id} item={item} onAttach={attach} showStatus={group.status} />
                    ))}
                  </ul>
                </section>
              ))}
              {!selected.length && <TaskTabEmpty tab={name} onAdd={addTask} />}
            </TabsContent>
          ))}
          <TabsContent
            value="Done"
            className="m-0 h-[min(30rem,calc(var(--tot-viewport-height,100svh)-12rem))] min-h-48 flex-none overflow-y-auto overscroll-contain px-2 pb-3"
          >
            {done.length > 0 && (
              <div className="flex items-center justify-between px-2 pt-1 pb-1">
                <h3 className="text-xs font-medium text-muted-foreground">Recently finished</h3>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground"
                  onPointerDown={preserveEditorFocus}
                  onClick={() => clear(done.map((item) => item.id))}
                >
                  Clear all
                </Button>
              </div>
            )}
            {clearError && (
              <p role="alert" className="px-2 pb-1 text-ui-xs text-destructive">
                {clearError}
              </p>
            )}
            <ul>
              {done.map((item) => (
                <Row key={item.id} item={item} onAttach={attach} onClear={() => clear([item.id], item.id)} />
              ))}
            </ul>
            {!done.length && <TaskTabEmpty tab="Done" onAdd={addTask} />}
          </TabsContent>
          <TabsContent
            value="Scheduled"
            className="m-0 h-[min(30rem,calc(var(--tot-viewport-height,100svh)-12rem))] flex-none overflow-y-auto overscroll-contain px-4 pb-4"
          >
            <ScheduledTasks
              onAdd={addTask}
              data={routines}
              onChange={setRoutines}
              loadError={routineError}
            />
          </TabsContent>
        </Tabs>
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
