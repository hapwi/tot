import type { ReactNode } from "react";

import { ArrowUpRightIcon, MessageSquarePlus, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { projectBrief } from "../../../../src/project-brief";
import { useWorkbenchJson } from "./code-view";
import { LocalBrowserLink } from "./local-navigation";
import { SurfaceState } from "./surface-state";

type Brief = ReturnType<typeof projectBrief>;

const stageLabel: Record<string, string> = {
  planned: "Planned",
  preparing: "Preparing",
  accepted: "Accepted",
  running: "In progress",
  blocked: "Blocked",
  "local-review": "Ready for review",
};
const noteLabel: Record<string, string> = {
  result: "Finished",
  unfinished: "Left open",
  observation: "Worker noted",
};

/** What Tot knows about this project and where it's heading. Reading it never starts work. */
export function ProjectBriefView({
  projectId,
  onAsk,
}: {
  projectId: string;
  onAsk: (text: string) => void;
}) {
  const { data, error, loading, reload } = useWorkbenchJson<Brief>(
    `/api/workbench/brief?${new URLSearchParams({ projectId })}`,
  );
  if (error && !data) return <SurfaceState kind="error" message={error} onRetry={reload} />;
  if (!data) return <SurfaceState kind="loading" label="Reading the project brief…" />;
  const empty =
    !data.direction.length &&
    !data.goals.length &&
    !data.recent.length &&
    !data.commitments.length &&
    !data.outputs.length;
  return (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{data.title}</h2>
            <p className="text-xs text-muted-foreground">
              What Tot has learned from your conversations and finished work. The bot and workers start from this.
            </p>
          </div>
          <Button variant="ghost" size="icon-xs" aria-label="Refresh brief" title="Refresh" onClick={reload}>
            <RefreshCwIcon className={cn(loading && "animate-spin motion-reduce:animate-none")} />
          </Button>
        </div>

        {empty && (
          <div className="rounded-xl border border-dashed border-border px-5 py-6 text-center">
            <p className="text-sm font-medium">No brief yet</p>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
              Tell Tot where this project is going, what’s decided and how you like the work done. It
              fills in as work finishes.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => onAsk(`Let's set the direction for ${data.title}: `)}
            >
              <MessageSquarePlus data-icon="inline-start" />
              Set direction with Tot
            </Button>
          </div>
        )}

        {data.suggestions.length > 0 && (
          <Section title="Suggested next" hint="From open goals, unfinished work and commitments. Nothing starts until you ask.">
            <ul className="flex flex-col gap-1.5">
              {data.suggestions.map((text) => (
                <li
                  key={text}
                  className="group flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <span className="min-w-0 flex-1 leading-relaxed">{text}</span>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="shrink-0 opacity-70 group-hover:opacity-100"
                    onClick={() => onAsk(`In ${data.title}: ${text}`)}
                  >
                    Ask Tot
                    <ArrowUpRightIcon data-icon="inline-end" />
                  </Button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {data.direction.length > 0 && (
          <Section title="Direction and decisions">
            <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
              {data.direction.map((item) => (
                <li key={item.key} className="flex items-start gap-3 px-3.5 py-2.5 text-sm">
                  <span
                    aria-hidden
                    className={cn(
                      "mt-2 size-1.5 shrink-0 rounded-full",
                      item.fromUser ? "bg-primary" : "bg-muted-foreground/40",
                    )}
                  />
                  <span className="min-w-0 flex-1 leading-relaxed">{item.value}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {item.fromUser ? "You" : "Tot"} · {relativeTime(item.updatedAt)}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {(data.goals.length > 0 || data.commitments.length > 0) && (
          <Section title="In progress">
            <ul className="flex flex-col gap-2">
              {data.goals.map((goal) => (
                <li key={goal.title} className="rounded-xl border border-border bg-card px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{goal.title}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
                        goal.stage === "blocked"
                          ? "bg-destructive/10 text-destructive"
                          : goal.stage === "running"
                            ? "bg-(--tot-waiting)/12 text-(--tot-waiting)"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {stageLabel[goal.stage] ?? goal.stage}
                    </span>
                  </div>
                  {goal.next.length > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">Next: {goal.next[0]}</p>
                  )}
                </li>
              ))}
              {data.commitments.map((item) => (
                <li key={item.key} className="rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm">
                  <span className="mr-2 text-[10px] font-medium text-(--tot-waiting) uppercase">Committed</span>
                  {item.value}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {data.recent.length > 0 && (
          <Section title="Recently">
            <ol className="relative flex flex-col gap-3 border-l border-border pl-4">
              {data.recent.map((note) => (
                <li key={note.id} className="relative">
                  <span
                    aria-hidden
                    className={cn(
                      "absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-background",
                      note.kind === "result"
                        ? "bg-(--tot-settled)"
                        : note.kind === "unfinished"
                          ? "bg-(--tot-waiting)"
                          : "bg-muted-foreground/50",
                    )}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {noteLabel[note.kind] ?? note.kind} · {relativeTime(note.at)}
                  </p>
                  <p className="line-clamp-4 text-sm leading-relaxed">{note.text}</p>
                </li>
              ))}
            </ol>
          </Section>
        )}

        {data.outputs.length > 0 && (
          <Section title="Library" hint="Pages and visuals Tot made for this project.">
            <ul className="grid grid-cols-1 gap-2 @md:grid-cols-2">
              {data.outputs.map((output) => (
                <li key={output.id}>
                  <LocalBrowserLink
                    href={`${location.origin}/api/artifact?${new URLSearchParams({ id: output.id })}`}
                    className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1 truncate">{output.title}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{relativeTime(output.createdAt)}</span>
                  </LocalBrowserLink>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {data.usage.threads > 0 && (
          <Section title="Usage">
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Last 7 days" value={data.usage.last7Days.inputTokens + data.usage.last7Days.outputTokens} turns={data.usage.last7Days.turns} />
              <Stat label="All time" value={data.usage.allTime.inputTokens + data.usage.allTime.outputTokens} turns={data.usage.allTime.turns} />
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Tokens Tot observed across {data.usage.threads} worker {data.usage.threads === 1 ? "thread" : "threads"} for this project. Not a bill.
            </p>
          </Section>
        )}
      </div>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div>
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
        {hint && <p className="text-[11px] text-muted-foreground/80">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, turns }: { label: string; value: number; turns: number }) {
  return (
    <div className="rounded-xl border border-border bg-card px-3.5 py-2.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">
        {value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : value}
        <span className="ml-1 text-xs font-normal text-muted-foreground">tokens</span>
      </p>
      <p className="text-[11px] text-muted-foreground">{turns} turns</p>
    </div>
  );
}
