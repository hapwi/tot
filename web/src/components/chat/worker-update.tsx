import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  PaperclipIcon,
  MessagesSquareIcon,
  ReplyIcon,
} from "@/components/icons";
import { useContext, type ReactNode } from "react";
import type { ProjectWorkerDetail } from "../../../../src/shared/project-worker-details";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Markdown } from "@/components/markdown";
import { CopyButton } from "@/components/copy-button";
import { splitWorkerTitle, workerResultPreview, type WorkerUpdate } from "@/lib/chat/worker-update";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { ProjectFavicon } from "@/components/agent-task";
import { useKnownProjects } from "@/state/selectors";

export function ProjectWorkerDetails({ reports }: { reports: ProjectWorkerDetail[] }) {
  const navigation = useContext(LocalNavigationContext);
  if (!reports.length) return null;
  return (
    <Collapsible className="group mt-1">
      <CollapsibleTrigger asChild>
        <Button size="xs" variant="ghost" className="text-muted-foreground">
          <ChevronDownIcon aria-hidden className="size-3 group-data-[state=closed]:-rotate-90" />
          Worker details{reports.length > 1 && ` (${reports.length})`}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 border-l pl-3">
        {reports.map(report => (
          <section key={report.runId}>
            <h4 className="text-ui font-medium">{report.title}</h4>
            {report.text ? <Markdown text={report.text} /> : <p>Worker run {report.status}.</p>}
            {report.truncated && <p className="text-xs text-muted-foreground">The full report is in the worker thread.</p>}
            {navigation && <Button variant="link" size="xs" onClick={() => navigation.thread(report.threadId, report.environmentId)}>
              Open worker thread
            </Button>}
          </section>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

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

/**
 * Keep the outcome and rich result cards in the conversation. Longer worker handoffs
 * are available on demand, and the Thread action still opens the exact originating run.
 */
export function WorkerUpdateCard({
  update,
  onReply,
  onOpenThread,
  stack,
}: {
  update: WorkerUpdate;
  onReply: () => void;
  /** Opens the worker thread that produced this result, when its exact run is known. */
  onOpenThread?: () => void;
  /** Neighbouring results: the gap between back-to-back results closes so they read as one group. */
  stack?: { above: boolean; below: boolean };
}) {
  const { project, task } = splitWorkerTitle(update.title);
  const projects = useKnownProjects();
  const projectRecord = project ? projects.find((item) => item.title === project) : undefined;
  const unreported = update.unreported;
  const Icon = deriveWorkerUpdateCardIcon(update, unreported);
  const result = update.result;
  const preview = workerResultPreview(update);
  const tone = deriveWorkerUpdateCardTone(update, unreported);
  const status = update.blocked ? "Blocked" : update.failed ? "Needs attention" : unreported ? "No result" : "Finished";
  return (
    <article
      data-slot="worker-update"
      aria-label={`${task}: ${status}`}
      className={cn(
        "grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1.5",
        stack?.above ? "pt-3" : "pt-5",
        stack?.below ? "pb-1" : "pb-3",
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4", tone)} />
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <h3
          className="min-w-0 max-w-full truncate text-ui font-medium text-foreground"
          title={task}
        >
          {task}
        </h3>
        <span className="flex min-w-0 items-center gap-1.5">
          {project && (
            <>
              <ProjectFavicon project={projectRecord} className="size-3.5 self-center" />
              <span className="max-w-40 truncate">{project}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <span className={cn(update.failed && "text-destructive")}>{status}</span>
        </span>
      </header>
      <div className="col-start-2 min-w-0 text-ui">
        {unreported ? (
          <p className="leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            The worker stopped before reporting a result. Its last note: “{update.result}”
          </p>
        ) : (
          <Markdown text={preview ?? result} resultCards />
        )}
      </div>
      {preview && (
        <details className="group col-start-2 min-w-0">
          <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronDownIcon aria-hidden className="size-3 group-open:rotate-180" />
            Worker details
          </summary>
          <Markdown text={result} resultCards />
        </details>
      )}
      <div className="col-start-2 -ml-2 flex min-w-0 flex-wrap items-center gap-1">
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
        {!unreported && (
          <CopyButton text={result} label="Copy result" className="text-muted-foreground" />
        )}
        {onOpenThread && (
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-foreground"
            aria-label={`Open thread for ${task}`}
            onClick={onOpenThread}
          >
            <MessagesSquareIcon aria-hidden />
            Thread
          </Button>
        )}
      </div>
    </article>
  );
}

function deriveWorkerUpdateCardTone(
  update: WorkerUpdate,
  unreported: boolean,
): "text-(--tot-waiting)" | "text-destructive" | "text-muted-foreground" | "text-(--tot-settled)" {
  if (update.blocked) return "text-(--tot-waiting)";
  return update.failed
    ? "text-destructive"
    : unreported
      ? "text-muted-foreground"
      : "text-(--tot-settled)";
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
  return update.blocked ? CircleDashedIcon : update.failed ? CircleXIcon : unreported ? CircleDashedIcon : CircleCheckIcon;
}
