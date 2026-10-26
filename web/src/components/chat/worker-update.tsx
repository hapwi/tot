import { ChevronDownIcon, CircleCheckIcon, CircleXIcon, PaperclipIcon } from "@/components/icons";
import type { ReactNode } from "react";
import { Markdown } from "@/components/markdown";
import { CopyButton } from "@/components/copy-button";
import { splitWorkerTitle, type WorkerUpdate } from "@/lib/chat/worker-update";
import { cn } from "@/lib/utils";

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

/** A report is worker evidence, not Tot's acceptance or proof of shipment. */
export function WorkerUpdateCard({ update }: { update: WorkerUpdate }) {
  const { project, task } = splitWorkerTitle(update.title);
  const status = update.failed ? "Failed" : "Finished";
  const Icon = update.failed ? CircleXIcon : CircleCheckIcon;
  return (
    <details className="group min-w-0 py-2" data-slot="worker-update">
      <summary
        className="flex max-w-2xl cursor-pointer list-none flex-col gap-0.5 rounded-xl border border-border/60 bg-card/40 px-3 py-2 outline-none transition-colors hover:bg-card/70 focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none [&::-webkit-details-marker]:hidden"
        title={update.title}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
          <Icon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              update.failed ? "text-destructive" : "text-(--tot-settled)",
            )}
          />
          <span
            className={cn(
              "shrink-0 font-medium",
              update.failed ? "text-destructive" : "text-(--tot-settled)",
            )}
          >
            <span className="sr-only">Worker </span>
            {status}
          </span>
          {project && <span className="min-w-0 truncate text-muted-foreground">· {project}</span>}
          <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
            <span className="group-open:hidden">Details</span>
            <span className="hidden group-open:inline">Hide</span>
            <ChevronDownIcon
              aria-hidden
              className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
          </span>
        </span>
        <span className="truncate text-[0.8125rem] font-medium text-foreground">{task}</span>
        {update.summary && (
          <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {update.summary}
          </span>
        )}
      </summary>
      <div className="mt-2 ml-3 flex max-w-2xl min-w-0 flex-col gap-2 border-l border-border pl-3">
        <p className="text-[0.8125rem] font-medium [overflow-wrap:anywhere]">{update.title}</p>
        <p className="text-[11px] text-muted-foreground">Worker-reported result</p>
        <Markdown text={update.body} />
        <CopyButton
          text={update.body}
          label="Copy report"
          showLabel
          className="self-start text-muted-foreground"
        />
      </div>
    </details>
  );
}
