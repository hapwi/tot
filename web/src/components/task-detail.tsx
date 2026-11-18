import { useContext, useEffect, type ReactNode } from "react";
import {
  ChevronRightIcon,
  CircleDashedIcon,
  GitPullRequestIcon,
  MessageCircleIcon,
  PackageCheckIcon,
} from "@/components/icons";
import { relativeTime, type WorkSummaryItem } from "@/lib/api";
import { providerLabel } from "@/lib/provider-label";
import { taskReference, taskWorking, taskListStatus, taskRemaining } from "@/lib/task-presentation";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { StateMark, stateTone } from "@/components/work-summary";
import { cn } from "@/lib/utils";
import { ProviderIcon } from "@/components/provider-icon";
import { ProjectFavicon } from "@/components/agent-task";
import {
  useDiscoveryProjects,
  useAgentList,
  useStoreSelector,
  usePendingInputs,
} from "@/state/selectors";
import { useWarmThread } from "@/hooks/use-native-thread";
import { knownThreadAgent } from "@/lib/native-thread-agent";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Button } from "@/components/ui/button";
import { keyedItems } from "@/lib/list-keys";
import { TaskReview } from "@/components/task-review";
import { Markdown } from "@/components/markdown";
import { TaskEvents } from "@/components/task-events";
import { requestQuestionFocus } from "@/state/ui-store";

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

function Section({
  title,
  count,
  tone,
  children,
}: {
  title: string;
  count?: number;
  /** "attention" marks what needs the user; "card" sets a section apart. */
  tone?: "attention" | "card";
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "flex min-w-0 flex-col gap-2",
        tone && "rounded-xl border p-4",
        tone === "card" && "border-border/70 bg-card/40",
        tone === "attention" && "border-(--tot-waiting)/40 bg-(--tot-waiting)/5",
      )}
    >
      <h3 className="flex items-baseline gap-1.5 text-ui-xs font-medium tracking-[-0.15px] text-muted-foreground uppercase">
        {title}
        {count !== undefined && <span className="font-normal tabular-nums">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/** Closed by default: the content stays complete and readable once opened. */
function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group min-w-0">
      <summary
        className={`flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden ${focusRing}`}
      >
        <ChevronRightIcon
          aria-hidden
          className="size-3 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {title}
      </summary>
      <div className="mt-2 min-w-0">{children}</div>
    </details>
  );
}

/** What is true now, what is in the way and what comes next, before any detail. */
function TaskOutlook({ task }: { task: WorkSummaryItem }) {
  const now = task.activity || task.progress;
  const nextCheck = task.nextWake
    ? new Date(task.nextWake.at).toLocaleString([], {
        timeZone: task.nextWake.timeZone,
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  if (!task.reason && !now && !task.next && !nextCheck) return null;
  return (
    <Section title="Now" tone="card">
      <div className="flex flex-col gap-1.5 [overflow-wrap:anywhere]">
        {task.reason && <p className="text-base leading-snug font-medium">{task.reason}</p>}
        {now && now !== task.reason && <p className="text-ui text-muted-foreground">{now}</p>}
        {task.next && (
          <p className="text-ui">
            <span className="mr-1.5 text-xs text-muted-foreground">Next</span>
            {task.next}
          </p>
        )}
        {task.nextWake && (
          <p className="text-ui text-muted-foreground" title={task.nextWake.timeZone}>
            Next check {nextCheck}
            {task.nextWake.reason ? ` · ${task.nextWake.reason}` : ""}
          </p>
        )}
      </div>
    </Section>
  );
}

function TaskDecisions({ task }: { task: WorkSummaryItem }) {
  const pending = usePendingInputs().filter(
    (input) =>
      input.status === "pending" &&
      task.threads.some(
        (thread) =>
          thread.threadId === input.threadId &&
          (!thread.environmentId || thread.environmentId === input.environmentId),
      ),
  );
  if (!pending.length && !task.review) return null;
  return (
    <Section title="Needs you" tone="attention">
      {task.review && (
        <div className="flex flex-col gap-1.5">
          <p className="text-ui">{task.review.needs}</p>
          {task.review.recommendation && (
            <p className="text-ui text-muted-foreground">
              Tot recommends: {task.review.recommendation}
            </p>
          )}
        </div>
      )}
      {pending.map((input) => (
        <div key={input.key} className="flex flex-col gap-2">
          {input.questions.map((question) => (
            <p key={question.id} className="text-ui">
              {question.question}
            </p>
          ))}
          <Button variant="secondary" size="sm" onClick={() => requestQuestionFocus(input.key)}>
            Answer question
          </Button>
        </div>
      ))}
    </Section>
  );
}

function TaskRemaining({ remaining }: { remaining: WorkSummaryItem["remaining"] }) {
  if (!remaining.length) return null;
  return (
    <Section title="Plan" count={remaining.length}>
      <ul className="flex flex-col">
        {keyedItems(taskRemaining({ remaining }), (item) => `${item.title}\u0000${item.gate}`).map(
          ({ key, item }) => (
            <li key={key} className="flex min-h-8 items-start gap-2 py-1 text-ui">
              <CircleDashedIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.title}</span>
              <span className="shrink-0 pt-px text-xs text-muted-foreground">
                {item.gate.replaceAll("-", " ")}
              </span>
            </li>
          ),
        )}
      </ul>
    </Section>
  );
}

function TaskThreads({ task }: { task: WorkSummaryItem }) {
  const threads = task.threads;
  const navigation = useContext(LocalNavigationContext);
  const agents = useAgentList();
  const primary = useStoreSelector((state) => state.meta?.connection?.environmentId);
  const warm = useWarmThread();
  const active = useSurfaceActive();
  useEffect(() => {
    if (!active) return;
    for (const thread of threads.slice(0, 2)) {
      const known = knownThreadAgent(thread.threadId, thread.environmentId, primary, agents, [
        task,
      ]);
      if (known) warm(known);
    }
  }, [active, threads, task, primary, agents, warm]);
  if (!threads.length) return null;
  return (
    <Section title="Work conversations" count={threads.length}>
      <ul className="flex flex-col gap-1.5">
        {threads.map((thread) => {
          const known = knownThreadAgent(thread.threadId, thread.environmentId, primary, agents, [
            task,
          ]);
          const providerName =
            thread.provider?.name ?? (known?.driverKind ? providerLabel(known.driverKind) : "");
          // A worker launched without its own title carries a clipped label; the task names it.
          const own = thread.title || known?.title || "";
          const title = !own || (/…\s*$/.test(own) && threads.length === 1) ? task.title : own;
          return (
            <li key={thread.threadId}>
              <button
                type="button"
                onPointerEnter={() => {
                  if (known) warm(known);
                }}
                onFocus={() => {
                  if (known) warm(known);
                }}
                onClick={() =>
                  navigation?.thread(
                    thread.threadId,
                    known?.environmentId ?? thread.environmentId,
                    known,
                  )
                }
                aria-label={`Open ${title}, ${thread.status.replaceAll("_", " ")}`}
                className={`grid min-h-12 w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-xl border border-border/70 bg-card/40 px-3 py-2 text-left transition-colors hover:bg-accent ${focusRing}`}
              >
                <span className="flex size-8 items-center justify-center rounded-lg bg-muted ring-1 ring-border/60">
                  {providerName ? (
                    <ProviderIcon
                      driverKind={thread.provider?.driverKind ?? known?.driverKind ?? null}
                      label={providerName}
                      className="size-4"
                    />
                  ) : (
                    <CircleDashedIcon aria-hidden className="size-4 text-muted-foreground" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-ui font-medium" title={title}>
                    {title}
                  </span>
                  <span className="block truncate text-ui-xs text-muted-foreground">
                    {[providerName, thread.model ?? known?.model].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span
                  className={cn(
                    "rounded-lg px-2 py-0.5 text-ui-2xs font-medium capitalize",
                    ["running", "starting", "preparing"].includes(thread.status)
                      ? "bg-(--tot-settled)/15 text-(--tot-settled)"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {thread.status.replaceAll("_", " ")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function TaskDelivery({ task }: { task: WorkSummaryItem }) {
  if (!task.pullRequests.length && !task.shipments.length) return null;
  const linkClass = `min-w-0 flex-1 rounded-sm underline-offset-4 hover:underline [overflow-wrap:anywhere] ${focusRing}`;
  return (
    <Section title="Delivery">
      <ul className="flex flex-col">
        {task.pullRequests.map((pr) => (
          <li key={pr.id} className="flex min-h-8 items-start gap-2 py-1 text-ui">
            <GitPullRequestIcon
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            />
            <a className={linkClass} href={pr.url} target="_blank" rel="noreferrer">
              {pr.title || `${pr.repository} #${pr.number}`}
            </a>
            <span className="shrink-0 pt-px text-xs text-muted-foreground">{pr.state}</span>
          </li>
        ))}
        {keyedItems(
          task.shipments,
          (shipment) => `${shipment.version ?? ""}\u0000${shipment.commitUrl ?? ""}`,
        ).map(({ key, item: shipment }) => (
          <li key={key} className="flex min-h-8 items-start gap-2 py-1 text-ui">
            <PackageCheckIcon
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            />
            {shipment.commitUrl ? (
              <a className={linkClass} href={shipment.commitUrl} target="_blank" rel="noreferrer">
                {shipment.version || "Recorded delivery"}
              </a>
            ) : (
              <span className="min-w-0 flex-1">{shipment.version || "Recorded delivery"}</span>
            )}
            <span className="shrink-0 pt-px text-xs text-muted-foreground">
              {shipment.shippedAt ? "Shipped" : "Not shipped"}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function TaskResult({ task }: { task: WorkSummaryItem }) {
  const summaries = task.resultSummaries?.filter((result) => result.summary.trim()) ?? [];
  return (
    <Section title="Result">
      {summaries.length ? (
        summaries.map((result) => (
          <Markdown key={result.messageId} text={result.summary} messageId={result.messageId} />
        ))
      ) : task.result ? (
        <Markdown text={task.result} />
      ) : (
        <p className="text-ui leading-relaxed text-muted-foreground">
          {taskWorking(task)
            ? "Work is underway. The result will appear here when it is saved."
            : task.threads.length
              ? "No result was saved for this task. Open a work conversation below to read what happened."
              : "No result was saved for this task. Discuss it with Tot to check the outcome."}
        </p>
      )}
    </Section>
  );
}

/** The stored report and the identifiers behind this task, exactly as recorded. */
function TaskDetails({ task }: { task: WorkSummaryItem }) {
  const ids: [string, string][] = [
    ["Task", task.id],
    ...task.workIds.filter((id) => id !== task.id).map((id): [string, string] => ["Work", id]),
    ...task.threads.map((thread): [string, string] => ["Thread", thread.threadId]),
  ];
  return (
    <div className="flex flex-col gap-4">
      {task.asked && (
        <Section title="You asked">
          <blockquote className="border-l-2 border-border pl-3 text-ui whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {task.asked}
          </blockquote>
        </Section>
      )}
      <Disclosure title="Technical details">
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {ids.map(([label, id]) => (
              <div key={`${label}:${id}`} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-mono [overflow-wrap:anywhere]">{id}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Disclosure>
    </div>
  );
}

export function TaskDetail({ task }: { task: WorkSummaryItem }) {
  const project = useDiscoveryProjects().find((item) => item.id === task.projectId);
  const status = taskListStatus(task);
  const attach = () => {
    window.dispatchEvent(new CustomEvent("tot-task-reference", { detail: taskReference(task) }));
    window.dispatchEvent(new Event("tot-close-work-area"));
  };
  return (
    <article className="flex h-full min-h-0 flex-col" aria-label={task.title}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
        <div className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-5 text-ui">
          {/* The full name and where the task stands, once, at the top. */}
          <header className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted ring-1 ring-border/60">
              <StateMark state={status.state} working={taskWorking(task)} className="size-4" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <h1 className="text-lg leading-snug font-medium text-balance [overflow-wrap:anywhere]">
                {task.title}
              </h1>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
                <span
                  className={cn(
                    "rounded-lg bg-muted px-2 py-0.5 font-medium",
                    stateTone[status.state],
                  )}
                >
                  {status.label}
                </span>
                {taskWorking(task) && !["working", "checking"].includes(status.state) && (
                  <span className="rounded-lg bg-muted px-2 py-0.5 font-medium">Working</span>
                )}
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProjectFavicon project={project} className="size-3.5" />
                  <span className="truncate">{task.project || "Workspace"}</span>
                </span>
                <span aria-hidden>·</span>
                <span className="shrink-0">Updated {relativeTime(task.updatedAt)}</span>
              </div>
            </div>
            <Button variant="outline" size="sm" className="shrink-0" onClick={attach}>
              <MessageCircleIcon data-icon="inline-start" />
              Discuss
            </Button>
          </header>
          {task.issue && (
            <Section title={task.issue.state === "open" ? "Open issue" : "Closed issue"}>
              {task.issue.assignees.length > 0 && (
                <p>Assigned to {task.issue.assignees.join(", ")}</p>
              )}
              {task.issue.labels.length > 0 && <p>{task.issue.labels.join(" · ")}</p>}
              {task.issue.lastComment && (
                <div>
                  <p className="text-xs text-muted-foreground">
                    Latest comment · {task.issue.commentCount} total
                  </p>
                  <p className="whitespace-pre-wrap break-words">{task.issue.lastComment}</p>
                </div>
              )}
            </Section>
          )}
          <TaskDecisions task={task} />
          <TaskOutlook task={task} />
          <TaskResult task={task} />
          <TaskReview key={`review:${task.id}`} task={task} />
          <TaskRemaining remaining={task.remaining} />
          <TaskThreads task={task} />
          <TaskDelivery task={task} />
          {task.pullRequests.length > 0 && (
            <TaskEvents key={`events:${task.id}`} taskId={task.id} />
          )}
          <TaskDetails task={task} />
        </div>
      </div>
    </article>
  );
}
