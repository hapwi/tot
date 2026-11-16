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
import type { Stack } from "@/lib/chat/result-stacks";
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
      <summary className="tot-card tot-card-interactive inline-flex min-h-7 max-w-full cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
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
  stack?: Stack;
}) {
  const { project, task } = splitWorkerTitle(update.title);
  const projects = useKnownProjects();
  const projectRecord = project ? projects.find((item) => item.title === project) : undefined;
  const unreported = !narrative && update.unreported;
  const Icon = deriveWorkerUpdateCardIcon(update, unreported);
  const result = narrative || update.result;
  const summary = deriveWorkerUpdateCardSummary(unreported, update, narrative);
  // Details earn their place only when they hold more than the summary already shows.
  const hasDetails = deriveWorkerUpdateCardHasDetails(unreported, result, summary);
  const tone = deriveWorkerUpdateCardTone(update, unreported);
  const status = update.failed ? "Needs attention" : unreported ? "No result" : "Finished";
  return (
    <Collapsible
      data-slot="worker-update"
      className={cn(
        "tot-card group/result min-w-0 overflow-hidden",
        // Back-to-back results join into one card with hairline dividers.
        stack?.above ? "-mt-px rounded-t-none" : "mt-3",
        stack?.below ? "mb-0 rounded-b-none shadow-none" : "mb-3",
      )}
    >
      {stack?.size && (
        <div className="flex items-center justify-between border-b px-4 py-2 text-xs text-muted-foreground">
          <span className="font-medium">Delivered</span>
          <span>{stack.size} results</span>
        </div>
      )}
      {/* One column: the mark says how the run ended, and everything else lines up under the title. */}
      <div className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 pt-3.5 pb-3">
        <Icon aria-hidden className={cn("mt-0.5 size-4", tone)} />
        <div className="flex min-w-0 items-center gap-3">
          <h3 className="min-w-0 flex-1 truncate text-ui font-medium" title={task}>
            {task}
          </h3>
          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {project && (
              <>
                <ProjectFavicon project={projectRecord} className="size-3.5 self-center" />
                <span className="max-w-40 truncate">{project}</span>
                {update.failed && <span aria-hidden>·</span>}
              </>
            )}
            {/* The mark already says a run finished; only a run that needs you says so in words. */}
            <span className={cn(update.failed ? "text-destructive" : "sr-only")}>{status}</span>
          </span>
        </div>
        {summary && (
          <p className="col-start-2 line-clamp-2 text-ui leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {summary}
          </p>
        )}
        <div className="col-start-2 mt-1 flex min-w-0 flex-wrap items-center gap-1.5 [&_[data-slot=button]]:h-6 [&_[data-slot=button]]:rounded-md [&_[data-slot=button]]:bg-foreground/[0.06] [&_[data-slot=button]]:px-2 [&_[data-slot=button]:hover]:bg-foreground/10 [&_[data-result-details]]:h-6 [&_[data-result-details]]:rounded-md [&_[data-result-details]]:bg-foreground/[0.06] [&_[data-result-details]]:px-2 [&_[data-result-details]:hover]:bg-foreground/10">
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
        </div>
      </div>
      {/* Height follows Radix's measured content, so opening grows smoothly instead of snapping. */}
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
        <div className="flex min-w-0 flex-col gap-3 border-t py-4 pr-4 pl-11 text-ui">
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

function deriveWorkerUpdateCardTone(
  update: WorkerUpdate,
  unreported: boolean,
): "text-destructive" | "text-muted-foreground" | "text-(--tot-settled)" {
  return update.failed
    ? "text-destructive"
    : unreported
      ? "text-muted-foreground"
      : "text-(--tot-settled)";
}

function deriveWorkerUpdateCardHasDetails(
  unreported: boolean,
  result: string,
  summary: string | null,
): boolean {
  return !unreported && result.trim() !== (summary ?? "").trim();
}

function deriveWorkerUpdateCardSummary(
  unreported: boolean,
  update: WorkerUpdate,
  narrative: string | undefined,
): string | null {
  return unreported
    ? `The worker stopped before reporting a result. Its last note: “${update.result}”`
    : narrative
      ? plainSummary(narrative)
      : update.summary;
}

function deriveWorkerUpdateCardIcon(
  update: WorkerUpdate,
  unreported: boolean,
): import("react").ForwardRefExoticComponent<
  Omit<
    import("react").SVGProps<SVGSVGElement> & {
      size?: number | string;
      absoluteStrokeWidth?: boolean;
    },
    "ref"
  > &
    import("react").RefAttributes<SVGSVGElement>
> {
  return update.failed ? CircleXIcon : unreported ? CircleDashedIcon : CircleCheckIcon;
}
