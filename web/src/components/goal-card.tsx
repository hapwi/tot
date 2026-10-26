import { memo, useContext, useState, type ReactNode } from "react";
import { ArrowUpRightIcon, ChevronDownIcon } from "@/components/icons";
import { useDiscoveryProjects, useReleases, useStoreSelector, useWork } from "@/state/selectors";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Item, ItemContent, ItemTitle } from "@/components/ui/item";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { providerLabel } from "@/lib/provider-label";
import { cn } from "@/lib/utils";
import type { GoalProgress, Work, Worker } from "@/lib/api";
import { keyedItems } from "@/lib/list-keys";

const labels: Record<string, string> = {
  accepted: "Reviewing",
  planned: "Planned",
  preparing: "Starting",
  running: "In progress",
  blocked: "Blocked",
  stopped: "Stopped",
  done: "Done",
  "local-review": "Ready for review",
  shipped: "Shipped",
};
const tones: Record<string, string> = {
  running: "bg-primary",
  preparing: "bg-primary/60",
  accepted: "bg-[var(--tot-waiting)]",
  blocked: "bg-destructive",
  stopped: "bg-muted-foreground/50",
  "local-review": "bg-[var(--tot-waiting)]",
};
const settled = new Set(["done", "shipped"]);

const workerName = (worker?: Worker) =>
  worker?.driverKind ? providerLabel(worker.driverKind) : "A worker";
const firstLine = (text: string) => text.trim().split("\n")[0];

/** What is true right now, from Tot's recorded summary or the live worker and outcome state. Never a placeholder. */
function progressLine(goal: GoalProgress, stage: string, current: Work | undefined) {
  if (goal.summary) return goal.summary;
  const worker = current?.workers?.[0];
  const where = worker?.projectTitle ? ` in ${worker.projectTitle}` : "";
  if (stage === "blocked")
    return current?.outcome?.evidence || current?.error || "Blocked. Details show what it needs.";
  if (stage === "running") return `${workerName(worker)} is working on this${where}.`;
  if (stage === "preparing") return `${workerName(worker)} is starting${where}.`;
  if (stage === "accepted") return "The worker finished its turn. Tot is checking the result.";
  if (stage === "local-review") return "Changes are ready for your local review.";
  if (stage === "stopped") return "Stopped. Nothing further runs until you resume it.";
  if (settled.has(stage)) return goal.completionEvidence[0]?.evidence || "Delivered.";
  return null;
}

function requestState(work: Work | undefined) {
  const worker = work?.workers?.[0];
  if (work?.outcome?.status === "completed" && work.outcome.completion === "assessed_outcome")
    return "Delivered";
  if (work?.outcome?.status === "blocked") return "Blocked";
  if (worker?.status === "running") return "Running";
  if (worker && ["preparing", "starting", "queued"].includes(worker.status)) return "Starting";
  return worker ? "Sent" : "Not started";
}

function RequestRow({
  workId,
  request,
  index,
  onOpen,
}: {
  workId: string;
  request: string;
  index: number;
  onOpen?: (id: string) => void;
}) {
  const work = useWork(workId);
  const note = work?.outcome?.evidence || work?.error;
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-baseline gap-3">
        <button
          className="min-w-0 flex-1 truncate text-left text-xs underline-offset-2 hover:underline focus-visible:outline-ring"
          title={request}
          onClick={() => onOpen?.(workId)}
        >
          <span className="text-muted-foreground">
            {index === 0 ? "Original" : `Follow-up ${index}`} ·{" "}
          </span>
          {firstLine(request)}
        </button>
        <span className="shrink-0 text-xs text-muted-foreground">{requestState(work)}</span>
      </div>
      {note && <p className="line-clamp-2 text-xs text-muted-foreground">{note}</p>}
      {work?.outcome?.dependsOn?.length ? (
        <p className="text-xs text-muted-foreground">
          Waiting on {work.outcome.dependsOn.join(", ")}
        </p>
      ) : null}
    </li>
  );
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

function GoalStatus({
  stage,
  projectTitle,
  followUps,
}: {
  stage: string;
  projectTitle: string | undefined;
  followUps: number;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tones[stage] ?? "bg-muted-foreground/40",
          stage === "running" && "motion-safe:animate-pulse",
        )}
      />
      <span className="shrink-0 font-medium text-foreground/80">{labels[stage] ?? "Planned"}</span>
      {projectTitle && <span className="min-w-0 truncate">· {projectTitle}</span>}
      {followUps > 0 && (
        <span className="shrink-0">
          · {followUps} follow-up{followUps === 1 ? "" : "s"}
        </span>
      )}
    </div>
  );
}

function GoalParts({
  parts,
  onOpen,
}: {
  parts: GoalProgress["parts"];
  onOpen?: ((id: string) => void) | undefined;
}) {
  if (!parts?.length) return null;
  return (
    <DetailSection title="Parts">
      <ul className="flex flex-col gap-1.5">
        {parts.map((part) => (
          <li key={part.id} className="flex flex-col gap-0.5">
            <div className="flex items-baseline gap-3">
              <button
                className="min-w-0 flex-1 truncate text-left text-xs underline-offset-2 hover:underline"
                onClick={() => onOpen?.(part.ownerWorkId)}
              >
                {part.label}
              </button>
              <span className="shrink-0 text-xs text-muted-foreground">
                {labels[part.state] ?? part.state}
              </span>
            </div>
            {part.blocker && <p className="text-xs text-muted-foreground">{part.blocker}</p>}
            {part.next && (
              <p className="text-xs">
                <span className="text-muted-foreground">Next </span>
                {part.next}
              </p>
            )}
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

function GoalDetails({
  goal,
  workId,
  onOpen,
}: {
  goal: GoalProgress;
  workId: string;
  onOpen?: ((id: string) => void) | undefined;
}) {
  const navigation = useContext(LocalNavigationContext);
  return (
    <CollapsibleContent className="mt-1 flex min-w-0 flex-col gap-3 border-t pt-3">
      <GoalParts parts={goal.parts} onOpen={onOpen} />
      {goal.done.length > 0 && (
        <DetailSection title="Done">
          <ul className="flex flex-col gap-1">
            {keyedItems(goal.done, (item) => item.evidence.itemId).map(({ key, item }) => (
              <li key={key} className="text-xs">
                {item.text}
                <button
                  className="ml-1.5 text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() => navigation?.thread(item.evidence.threadId)}
                >
                  Source
                </button>
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
      {goal.next.length > 1 && (
        <DetailSection title="Next steps">
          <ol className="flex list-inside list-decimal flex-col gap-1 text-xs">
            {keyedItems(goal.next, String).map(({ key, item }) => (
              <li key={key}>{item}</li>
            ))}
          </ol>
        </DetailSection>
      )}
      <DetailSection title={goal.revisions.length === 1 ? "Your request" : "Your requests"}>
        <ul className="flex flex-col gap-1.5">
          {goal.revisions.map((revision, i) => (
            <RequestRow
              key={revision.workId}
              workId={revision.workId}
              request={revision.request}
              index={i}
              onOpen={onOpen}
            />
          ))}
        </ul>
      </DetailSection>
      <div className="-ml-2 flex flex-wrap gap-1">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => navigation?.activity(goal.currentWorkId ?? workId)}
        >
          Tot’s activity
        </Button>
        {goal.canRefine && (
          <Button variant="ghost" size="xs" onClick={() => navigation?.refine(workId, goal.title)}>
            Refine goal
          </Button>
        )}
      </div>
    </CollapsibleContent>
  );
}

/** A shipped stage counts only with a verified shipped release for the current work. */
function useGoalStage(goal: GoalProgress | null | undefined) {
  const releases = useReleases();
  if (!goal) return null;
  return goal.stage === "shipped" &&
    !releases.some(
      (release) => release.workId === goal.currentWorkId && release.status === "shipped",
    )
    ? "done"
    : goal.stage;
}

export const GoalCard = memo(function GoalCard({
  workId,
  onOpen,
}: {
  workId: string;
  onOpen?: (id: string) => void;
}) {
  const goal = useStoreSelector((state) => state.workById.get(workId)?.goal);
  const current = useWork(goal?.currentWorkId ?? workId);
  const projects = useDiscoveryProjects();
  const stage = useGoalStage(goal);
  const navigation = useContext(LocalNavigationContext);
  const [open, setOpen] = useState(false);
  if (!goal || !stage) return null;
  const worker = current?.workers?.[0];
  const progress = progressLine(goal, stage, current);
  const next = settled.has(stage) ? undefined : goal.next[0];
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Item variant="outline" size="xs" aria-label={`${goal.title}, ${labels[stage] ?? "Planned"}`}>
        <ItemContent className="min-w-0 gap-1.5">
          <GoalStatus
            stage={stage}
            projectTitle={projects.find((p) => p.id === goal.projectId)?.title}
            followUps={goal.revisions.length - 1}
          />
          <ItemTitle className="line-clamp-2 text-sm leading-snug">{goal.title}</ItemTitle>
          {progress && <p className="line-clamp-3 text-sm text-muted-foreground">{progress}</p>}
          {next && (
            <p className="text-xs">
              <span className="text-muted-foreground">Next </span>
              {next}
            </p>
          )}
          <div className="-ml-2 mt-0.5 flex flex-wrap items-center gap-1">
            {worker && (
              <Button variant="ghost" size="xs" onClick={() => navigation?.thread(worker.threadId)}>
                Open worker thread
                <ArrowUpRightIcon data-icon="inline-end" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onOpen?.(goal.currentWorkId ?? workId)}
            >
              View assignment
            </Button>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="xs" aria-expanded={open}>
                {open ? "Hide details" : "Show details"}
                <ChevronDownIcon
                  data-icon="inline-end"
                  className={cn("transition-transform", open && "rotate-180")}
                />
              </Button>
            </CollapsibleTrigger>
          </div>
          <GoalDetails goal={goal} workId={workId} onOpen={onOpen} />
        </ItemContent>
      </Item>
    </Collapsible>
  );
});
