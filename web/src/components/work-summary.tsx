// Tot's task panel attaches to the composer; agents live in the header popover.
import { useState } from "react";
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
    <span className="flex min-w-0 max-w-40 items-center gap-1.5">
      <ProjectFavicon project={project} className="size-3.5" />
      <span className="truncate">{item.project}</span>
    </span>
  );
}

const attentionStates = new Set(["needs-input", "blocked", "budget-wait", "failed"]);

/**
 * Title first; status, project and providers on one quiet line beneath it. The status moves to the
 * right of the title from sm up. One reason line appears only where the task needs attention.
 */
function Row({ item }: { item: WorkSummaryItem }) {
  const done = finished(item);
  const needsLook = attentionStates.has(item.state) || item.state === "held";
  const detail = done || !needsLook ? null : (item.reason ?? item.next ?? null);
  const tone = attentionStates.has(item.state)
    ? cn("font-medium", stateTone[item.state])
    : "text-muted-foreground";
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
        title={item.asked ? `You asked: ${item.asked}` : undefined}
        aria-label={`${item.title}${item.project ? `, ${item.project}` : ""}, ${item.label}${taskWorking(item) ? ", working" : ""}. Attach task to draft`}
        className="grid w-full min-w-0 grid-cols-[minmax(1.25rem,auto)_minmax(0,1fr)_auto] items-start gap-x-2.5 rounded-md px-2 py-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <RowState item={item} />
        <span className="flex min-w-0 flex-col gap-1">
          <span
            className={cn(
              "truncate text-[0.8125rem] leading-5",
              done ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {item.title}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
            <span className={cn("sm:hidden", tone)}>{item.label}</span>
            <RowProject item={item} />
            <RowProviders threads={item.threads} />
          </span>
          {detail && <span className="truncate text-muted-foreground">{detail}</span>}
        </span>
        <span className={cn("hidden shrink-0 text-right leading-5 sm:block", tone)}>
          {item.label}
        </span>
      </button>
    </li>
  );
}

/** One line while closed; the user's own toggle opens the task list. Finished work folds away. */
export function WorkSummary() {
  const allItems = useWorkSummary();
  const now = useNow(15_000);
  const items = allItems.filter((item) => taskVisible(item, now));
  const open = useUiState((state) => state.workSummaryOpen);
  const [showFinished, setShowFinished] = useState(false);
  if (!items.length) return null;
  const active = items.filter((item) => !finished(item)),
    done = items.filter(finished);
  return (
    <section
      aria-label="Tasks"
      data-slot="work-summary"
      className="pointer-events-auto mx-5 rounded-t-xl border border-b-0 border-border/80 bg-(--tot-composer-surface) px-1 py-0.5 text-xs sm:mx-7"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="work-summary-rows"
        onClick={toggleWorkSummary}
        onPointerDown={preserveEditorFocus}
        aria-label={`Tasks: ${headline(items)}. ${open ? "Hide" : "Show"} list`}
        className="flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-2 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground/80">Tasks</span>
        <span className="truncate tabular-nums">{headline(items)}</span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            !open && "rotate-180",
          )}
        />
      </button>
      <div
        id="work-summary-rows"
        hidden={!open}
        className="max-h-[clamp(4.5rem,calc(var(--tot-viewport-height,100svh)*0.3),16rem)] overflow-y-auto overscroll-contain"
      >
        {open && (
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
