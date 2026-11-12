import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  PaperclipIcon,
  ReplyIcon,
} from "@/components/icons";
import type { ReactNode } from "react";
import { Markdown } from "@/components/markdown";
import { CopyButton } from "@/components/copy-button";
import { splitWorkerTitle, type WorkerUpdate } from "@/lib/chat/worker-update";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { plainSummary } from "@/lib/outcomes";
import { ProjectFavicon } from "@/components/agent-task";
import { useKnownProjects } from "@/state/selectors";

export function WorkerFilesCard({
  caption,
  count,
  children,
}: {
  caption: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <details className="group min-w-0 py-3" data-slot="worker-files">
      <summary className="tot-card tot-card-interactive inline-flex min-h-7 max-w-full cursor-pointer list-none items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
        <PaperclipIcon aria-hidden className="size-3.5 shrink-0" />
        <span>Files</span>
        <span className="text-muted-foreground tabular-nums">{count}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-3 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="tot-card mt-2 flex min-w-0 flex-col gap-2 p-3">
        {caption && <Markdown text={caption} />}
        <div className="flex flex-wrap gap-2">{children}</div>
      </div>
    </details>
  );
}

/** A completed run keeps its own result; current task gates live in Tasks, not below this card. */
export function WorkerUpdateCard({
  update,
  narrative,
  onReply,
  actions,
  stack,
}: {
  update: WorkerUpdate;
  narrative?: string;
  onReply: () => void;
  actions?: ReactNode;
  /** Neighbouring results: the gap between back-to-back cards closes so they read as one group. */
  stack?: { above: boolean; below: boolean };
}) {
  const { project, task } = splitWorkerTitle(update.title);
  const projects = useKnownProjects();
  const projectRecord = project ? projects.find((item) => item.title === project) : undefined;
  const unreported = !narrative && update.unreported;
  const Icon = update.failed ? CircleXIcon : unreported ? CircleDashedIcon : CircleCheckIcon;
  const result = narrative || update.result;
  const summary = unreported
    ? `The worker stopped before reporting a result. Its last note: “${update.result}”`
    : narrative
      ? plainSummary(narrative)
      : update.summary;
  // Details earn their place only when they hold more than the summary already shows.
  const hasDetails = !unreported && result.trim() !== (summary ?? "").trim();
  const tone = update.failed
    ? "text-destructive"
    : unreported
      ? "text-muted-foreground"
      : "text-(--tot-settled)";
  const status = update.failed ? "Needs attention" : unreported ? "No result" : "Finished";
  return (
    <Collapsible
      data-slot="worker-update"
      className={cn(
        "tot-card group/result max-w-2xl min-w-0 overflow-hidden",
        stack?.above ? "mt-0" : "mt-3",
        stack?.below ? "mb-1.5" : "mb-3",
      )}
    >
      <div className="flex min-w-0 items-start gap-3 px-3.5 pt-3.5">
        {/* The project's own icon identifies the card; the corner badge says how the run ended. */}
        <span className="tot-card-tile relative mt-0.5 size-9">
          {project ? (
            <ProjectFavicon project={projectRecord} className="size-4.5" />
          ) : (
            <Icon aria-hidden className={cn("size-4", tone)} />
          )}
          {project && (
            <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-card">
              <Icon aria-hidden className={cn("size-3.5", tone)} />
            </span>
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate text-ui font-semibold leading-5" title={task}>
              {task}
            </h3>
            <span className={cn("tot-status-chip", tone)}>{status}</span>
          </div>
          {summary && (
            <p className="line-clamp-2 text-ui leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
              {summary}
            </p>
          )}
        </div>
      </div>
      {/* One quiet footer: where it ran on the left, what you can do on the right. */}
      <div className="flex min-w-0 items-center gap-1 pt-1.5 pr-2 pb-2 pl-[3.875rem]">
        {project && (
          <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">{project}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            aria-label={`Reply about ${task}`}
            onPointerDown={preserveEditorFocus}
            onClick={onReply}
          >
            <ReplyIcon aria-hidden />
            Reply
          </Button>
          {actions}
          {hasDetails && (
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground hover:text-foreground"
                data-result-details
                aria-label={`Result details for ${task}`}
              >
                Details
                <ChevronDownIcon
                  aria-hidden
                  className="transition-transform duration-200 group-data-[state=open]/result:rotate-180 motion-reduce:transition-none"
                />
              </Button>
            </CollapsibleTrigger>
          )}
        </span>
      </div>
      {/* Height follows Radix's measured content, so opening grows smoothly instead of snapping. */}
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
        <div className="flex min-w-0 flex-col gap-3 border-t bg-muted/40 py-3.5 pr-3.5 pl-[3.875rem] text-ui">
          <Markdown text={result} resultCards />
          <CopyButton
            text={result}
            label="Copy result"
            showLabel
            className="self-start text-muted-foreground"
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
