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
      <summary className="inline-flex min-h-7 max-w-full cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-[11px] text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
        <PaperclipIcon aria-hidden className="size-3.5 shrink-0" />
        <span>Files</span>
        <span className="text-muted-foreground tabular-nums">{count}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-3 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="mt-2 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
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
}: {
  update: WorkerUpdate;
  narrative?: string;
  onReply: () => void;
  actions?: ReactNode;
}) {
  const { project, task } = splitWorkerTitle(update.title);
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
  return (
    <Collapsible
      data-slot="worker-update"
      className="group/result my-3 max-w-2xl min-w-0 overflow-hidden rounded-lg border border-border bg-card text-foreground"
    >
      <div className="flex min-w-0 flex-col gap-1.5 px-3.5 pt-3 pb-1">
        <div className="flex min-w-0 items-start gap-2.5">
          <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone)} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <h3 className="min-w-0 flex-1 text-ui font-medium leading-5 [overflow-wrap:anywhere]">
                {task}
              </h3>
              <span className={`shrink-0 text-ui-2xs font-medium ${tone}`}>
                {update.failed ? "Needs attention" : unreported ? "No result" : "Finished"}
              </span>
            </div>
            {project && (
              <span className="truncate text-ui-xs text-muted-foreground">{project}</span>
            )}
            {summary && (
              <p className="line-clamp-3 pt-0.5 text-ui leading-relaxed text-foreground/80 [overflow-wrap:anywhere]">
                {summary}
              </p>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-0.5 py-1.5 pr-1.5 pl-8">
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
              className="ml-auto text-muted-foreground hover:text-foreground"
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
      {/* Height follows Radix's measured content, so opening grows smoothly instead of snapping. */}
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
        <div className="flex min-w-0 flex-col gap-3 border-t border-border px-3.5 py-3 text-ui">
          <Markdown text={result} />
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
