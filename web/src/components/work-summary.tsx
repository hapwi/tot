// Tot's managed task list opens from the header; the composer row keeps only background activity.
import { useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  PlusIcon,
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
  ArchiveIcon,
  SparklesIcon,
} from "@/components/icons";

import {
  getJson,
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
import { TaskHistoryClear } from "@/components/task-history-clear";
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
function Row({
  item,
  showStatus = true,
  clearable = false,
}: {
  item: WorkSummaryItem;
  showStatus?: boolean;
  clearable?: boolean;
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
        onClick={() => {
          if (navigation) navigation.work(item.id);
          else
            window.dispatchEvent(
              new CustomEvent("tot-task-reference", { detail: taskReference(item) }),
            );
          closeWorkSummary();
        }}
        onPointerDown={preserveEditorFocus}
        title={context}
        aria-label={`${item.title}${item.project ? `, ${item.project}` : ""}, ${status.label}. Open task`}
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
      {clearable && <TaskHistoryClear taskId={item.id} title={item.title} compact />}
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

/** Tot's to-do list in the header: what it is working on, what needs you and what is next. */
const TASK_TABS = ["Active", "Up next", "Scheduled", "History"] as const;
type TaskHistory = { items: WorkSummaryItem[]; next: number | null };
const TAB_EMPTY = {
  Active: {
    icon: SparklesIcon,
    title: "All clear",
    description:
      "Nothing needs you and nothing is running. Ask Tot to take something on and it appears here.",
  },
  "Up next": {
    icon: ListChecksIcon,
    title: "Nothing waiting",
    description: "New tasks queued to start appear here. Paused and earlier work stays in History.",
  },
  History: {
    icon: ArchiveIcon,
    title: "No task history yet",
    description:
      "Finished, paused and earlier tasks stay here with their saved status and results.",
  },
} as const;
/** One quiet, centered state per tab: what belongs here, and the one useful next step. */
function TaskTabEmpty({
  tab,
  loading,
  onAdd,
  onOlder,
}: {
  tab: keyof typeof TAB_EMPTY;
  loading: boolean;
  onAdd: () => void;
  onOlder?: () => void;
}) {
  const copy = TAB_EMPTY[tab];
  const Icon = copy.icon;
  return (
    <Empty className="h-full min-h-56 gap-4 border-0 p-6">
      <EmptyHeader className="gap-1.5">
        <EmptyMedia variant="icon" className="mb-1 size-10 rounded-xl text-muted-foreground">
          {loading ? (
            <Loader2Icon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <Icon aria-hidden className="size-4" />
          )}
        </EmptyMedia>
        <EmptyTitle className="text-sm">{loading ? "Loading tasks…" : copy.title}</EmptyTitle>
        {!loading && (
          <EmptyDescription className="max-w-72 text-ui">{copy.description}</EmptyDescription>
        )}
      </EmptyHeader>
      {!loading && (tab !== "History" || onOlder) && (
        <EmptyContent>
          {tab === "History" ? (
            <Button variant="ghost" size="sm" onClick={onOlder}>
              Show older tasks
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={onAdd}>
              <PlusIcon aria-hidden />
              Add a task
            </Button>
          )}
        </EmptyContent>
      )}
    </Empty>
  );
}
export function TasksMenu() {
  const allItems = useWorkSummary();
  const open = useUiState((state) => state.workSummaryOpen);
  const [tab, setTab] = useState("Active");
  const [history, setHistory] = useState<TaskHistory>({ items: [], next: null });
  const [cleared, setCleared] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const onClear = (event: Event) => {
      const { cleared: ids, all } = (event as CustomEvent<{ cleared: string[]; all: boolean }>)
        .detail;
      setCleared((prior) => new Set([...prior, ...ids]));
      setHistory((prior) => ({
        items: prior.items.filter((item) => !ids.includes(item.id)),
        next: all ? null : prior.next,
      }));
    };
    window.addEventListener("tot-task-history-cleared", onClear);
    return () => window.removeEventListener("tot-task-history-cleared", onClear);
  }, []);
  // Drop the optimistic hide once the host acknowledges it. A later run of that task can return.
  useEffect(() => {
    setCleared((prior) => {
      const next = new Set(
        [...prior].filter((id) => {
          const live = allItems.find((item) => item.id === id);
          return live && !live.dismissedAt && !taskWorking(live);
        }),
      );
      return next.size === prior.size ? prior : next;
    });
  }, [allItems]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [routines, setRoutines] = useState<RoutinesResponse | null>(null);
  const [routineError, setRoutineError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setLoading(true);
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
    getJson<TaskHistory>("/api/tasks")
      .then((data) => {
        if (!disposed) {
          setHistory(data);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setError(reason instanceof Error ? reason.message : "Task history unavailable.");
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [open]);
  const items = [
    ...new Map([...history.items, ...allItems].map((item) => [item.id, item])).values(),
  ].filter((item) => !item.dismissedAt && !cleared.has(item.id));
  // History pages must never reintroduce an item absent from the current summary into live tabs.
  const liveIds = new Set(allItems.map((item) => item.id));
  const placement = (item: WorkSummaryItem) => taskTab(item, Date.now(), liveIds.has(item.id));
  const active = items.filter((item) => placement(item) !== "History");
  const selected = items.filter((item) => placement(item) === tab);
  if (tab === "History") selected.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const groups = GROUPS.filter((group) =>
    tab === "Active" ? group.label !== "Up next" : group.label === "Up next",
  )
    .map((group) => ({
      ...group,
      items: selected.filter((item) => group.states.includes(taskListStatus(item).state)),
    }))
    .filter((group) => group.items.length);
  const loadOlder = () => {
    if (history.next === null) return;
    setLoading(true);
    getJson<TaskHistory>(`/api/tasks?offset=${history.next}`)
      .then((data) =>
        setHistory((prior) => ({ items: [...prior.items, ...data.items], next: data.next })),
      )
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Could not load more tasks."),
      )
      .finally(() => setLoading(false));
  };
  const needsYou = active.some((item) => taskListStatus(item).state === "needs-input");
  const addTask = () => {
    closeWorkSummary();
    window.dispatchEvent(
      new CustomEvent("tot-compose", {
        detail: tab === "Scheduled" ? "Set up a routine that " : "I'd like you to ",
      }),
    );
  };
  return (
    <Popover open={open} onOpenChange={(next) => next !== open && toggleWorkSummary()}>
      <PopoverTrigger asChild>
        <Button
          variant="floating"
          className="pointer-events-auto relative h-7 gap-1.5 rounded-[min(var(--radius-md),12px)] px-2 text-ui-xs font-medium"
          aria-label={`Tasks: ${active.length ? headline(active) : "Nothing active or queued"}`}
          title="Tasks"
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
        className="w-[min(34rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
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
                className="min-w-0 gap-1 px-1 text-xs sm:gap-1.5 sm:px-2.5 sm:text-ui data-[state=active]:bg-muted data-[state=active]:text-foreground data-active:shadow-none"
              >
                {name}
                <span className="min-w-4 text-center text-ui-xs text-muted-foreground tabular-nums">
                  {name === "Scheduled"
                    ? (routines?.routines.length ?? "…")
                    : items.filter((item) => placement(item) === name).length}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          {TASK_TABS.filter((name) => name !== "Scheduled").map((name) => (
            <TabsContent
              key={name}
              value={name}
              className="m-0 h-[min(30rem,calc(var(--tot-viewport-height,100svh)-12rem))] min-h-48 flex-none overflow-y-auto overscroll-contain px-2 pb-3"
            >
              {name === "History" ? (
                <>
                  {(selected.length > 0 || history.next !== null) && (
                    <div className="flex items-center justify-between gap-2 px-2 pb-2">
                      <p className="text-xs text-muted-foreground">
                        Earlier work and saved results
                      </p>
                      <TaskHistoryClear />
                    </div>
                  )}
                  <ul>
                    {selected.map((item) => (
                      <Row
                        key={item.id}
                        clearable
                        item={liveIds.has(item.id) ? item : { ...item, isWorking: false }}
                      />
                    ))}
                  </ul>
                </>
              ) : (
                groups.map((group) => (
                  <section key={group.label} aria-label={group.label} className="mb-2">
                    <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                      {group.label}
                    </h3>
                    <ul>
                      {group.items.map((item) => (
                        <Row key={item.id} item={item} showStatus={group.status} />
                      ))}
                    </ul>
                  </section>
                ))
              )}
              {!selected.length && (
                <TaskTabEmpty
                  tab={name}
                  loading={loading}
                  onOlder={name === "History" && history.next !== null ? loadOlder : undefined}
                  onAdd={addTask}
                />
              )}
              {error && (
                <p role="alert" className="px-2 py-2 text-xs text-destructive">
                  {error}
                </p>
              )}
              {name === "History" && selected.length > 0 && history.next !== null && (
                <Button variant="ghost" size="sm" disabled={loading} onClick={loadOlder}>
                  {loading ? "Loading…" : "Show older tasks"}
                </Button>
              )}
            </TabsContent>
          ))}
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
