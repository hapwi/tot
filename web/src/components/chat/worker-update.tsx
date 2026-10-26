import {
  ChevronDownIcon,
  CircleCheckIcon,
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
  const Icon = update.failed ? CircleXIcon : CircleCheckIcon;
  const result = narrative || update.result;
  const summary = narrative ? plainSummary(narrative) : update.summary;
  return (
    <Collapsible
      data-slot="worker-update"
      className="group/result my-3 max-w-2xl min-w-0 rounded-xl border border-border/60 bg-card/40 text-foreground"
    >
      <div className="flex min-w-0 flex-col gap-2 px-4 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
          <Icon
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              update.failed ? "text-destructive" : "text-(--tot-settled)",
            )}
          />
          <span
            className={cn(
              "font-medium",
              update.failed ? "text-destructive" : "text-(--tot-settled)",
            )}
          >
            {update.failed ? "Needs attention" : "Work finished"}
          </span>
          {project && <span className="min-w-0 truncate">{project}</span>}
        </div>
        <h3 className="text-body font-medium leading-snug [overflow-wrap:anywhere]">{task}</h3>
        {summary && (
          <p className="text-ui leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {summary}
          </p>
        )}
      </div>
      <div className="flex items-center gap-1 px-2 pb-2">
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Reply about ${task}`}
          onPointerDown={preserveEditorFocus}
          onClick={onReply}
        >
          <ReplyIcon aria-hidden />
          Reply
        </Button>
        {actions}
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto text-muted-foreground"
            aria-label={`Result details for ${task}`}
          >
            <span className="group-data-[state=open]/result:hidden">Details</span>
            <span className="hidden group-data-[state=open]/result:inline">Less</span>
            <ChevronDownIcon
              aria-hidden
              className="transition-transform group-data-[state=open]/result:rotate-180 motion-reduce:transition-none"
            />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="flex min-w-0 flex-col gap-3 border-t border-border/60 px-4 py-3 text-ui">
          <Markdown text={result} />
          <div className="flex min-w-0 flex-col gap-2">
            <CopyButton
              text={result}
              label="Copy result"
              showLabel
              className="self-start text-muted-foreground"
            />
            <details className="group/evidence min-w-0 flex-1 text-muted-foreground">
              <summary className="ml-auto flex w-fit cursor-pointer list-none items-center gap-1 rounded-md px-2 py-1 text-ui-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
                Technical details
                <ChevronDownIcon
                  aria-hidden
                  className="size-3 transition-transform group-open/evidence:rotate-180"
                />
              </summary>
              <div className="mt-3 text-ui-xs">
                <Markdown text={update.body} />
              </div>
            </details>
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
