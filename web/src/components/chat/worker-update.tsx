import { ChevronDownIcon, GitPullRequestArrowIcon, PaperclipIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Markdown } from "@/components/markdown";
import type { WorkerUpdate } from "@/lib/chat/worker-update";
import { cn } from "@/lib/utils";

export function WorkerFilesCard({ caption, count, children }: { caption: string; count: number; children: ReactNode }) {
  return <details className="group min-w-0 py-3" data-slot="worker-files">
    <summary className="inline-flex min-h-7 max-w-full cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-[11px] text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
      <PaperclipIcon aria-hidden className="size-3.5 shrink-0" />
      <span>Files</span>
      <span className="text-muted-foreground tabular-nums">{count}</span>
      <ChevronDownIcon aria-hidden className="size-3 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
    </summary>
    <div className="mt-2 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
      {caption && <Markdown text={caption} />}
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  </details>;
}

/** A report is worker evidence, not Tot's acceptance or proof of shipment. */
export function WorkerUpdateCard({ update }: { update: WorkerUpdate }) {
  return (
    <details className="group min-w-0 py-3" data-slot="worker-update">
      <summary
        className={cn(
          "flex min-h-7 max-w-full cursor-pointer list-none flex-col items-start gap-1 rounded-lg border border-border bg-card px-3 py-2 text-[11px] text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden",
          update.failed && "text-(--tot-waiting)",
        )}
        title={update.title}
      >
        <span className="flex min-w-0 max-w-full items-center gap-1.5">
          <GitPullRequestArrowIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{update.title}</span>
          <span className="shrink-0">{update.failed ? "Worker failed" : "Worker finished"}</span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </span>
        {update.summary && <span className="max-w-prose text-xs leading-relaxed text-foreground">{update.summary}</span>}
      </summary>
      <div className="mt-2 min-w-0 rounded-lg border border-border bg-card p-3">
        <p className="mb-2 text-[11px] text-muted-foreground">Worker-reported result</p>
        <Markdown text={update.body} />
      </div>
    </details>
  );
}
