import { useContext, useEffect, useState } from "react";
import { getJson, type WorkSummaryItem } from "@/lib/api";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { Button } from "@/components/ui/button";

export function TaskReview({ task }: { task: WorkSummaryItem }) {
  const navigation = useContext(LocalNavigationContext);
  const [loaded, setLoaded] = useState<NonNullable<WorkSummaryItem["reviewEvidence"]>>([]);
  const [error, setError] = useState<string | null>(null);
  const heads = task.pullRequests.map((pr) => `${pr.id}:${pr.headCommit ?? ""}`).join("|");
  useEffect(() => {
    if (task.reviewEvidence) return;
    let disposed = false;
    getJson<NonNullable<WorkSummaryItem["reviewEvidence"]>>(
      `/api/tasks/review?taskId=${encodeURIComponent(task.id)}`,
    )
      .then((data) => {
        if (!disposed) {
          setLoaded(data);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setError(reason instanceof Error ? reason.message : "Review evidence unavailable.");
      });
    return () => {
      disposed = true;
    };
  }, [task.id, task.updatedAt, task.reviewEvidence, heads]);
  const evidence = task.reviewEvidence ?? loaded;
  if (error)
    return (
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
    );
  if (!evidence.length) return null;
  return (
    <section
      aria-label="Review result"
      className="flex flex-col gap-4 border-t border-border/70 pt-4"
    >
      <h3 className="text-sm font-medium">Review result</h3>
      {evidence.map((result) => {
        const worker = task.threads.find((thread) => thread.threadId === result.threadId);
        const freshness = task.pullRequests.some(
          (pr) => result.heads[pr.id] && pr.headCommit && result.heads[pr.id] !== pr.headCommit,
        )
          ? "stale"
          : result.freshness;
        return (
          <div key={result.id} className="flex flex-col gap-3">
            <p className="text-ui leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {result.summary}
            </p>
            <p
              className={`text-xs ${freshness === "stale" ? "text-(--tot-waiting)" : "text-muted-foreground"}`}
            >
              {freshness === "stale"
                ? "The PR has changed since this report. Review evidence needs refreshing."
                : freshness === "current"
                  ? "Last observed PR head matches this report."
                  : "This report is not tied to a verified current PR head."}
            </p>
            {Object.entries(result.heads).map(([id, head]) => (
              <p key={id} className="break-all text-xs text-muted-foreground">
                {id} · {head.slice(0, 12)}
              </p>
            ))}
            {result.changedFiles.length > 0 && (
              <details className="text-xs">
                <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                  {result.changedFiles.length} changed files
                </summary>
                <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">
                  {result.changedFiles.map((file) => (
                    <li key={file} className="break-all font-mono">
                      {file}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex flex-wrap gap-2">
              {worker?.projectId && navigation?.changes && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => navigation.changes?.(worker.projectId!, worker.threadId)}
                >
                  View changes
                </Button>
              )}
              {result.proofs.map((proof) => (
                <Button
                  key={proof.messageId}
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent("tot-show-proof", { detail: proof.messageId }),
                    )
                  }
                >
                  {proof.names.join(", ")}
                </Button>
              ))}
            </div>
            <div>
              <h4 className="mb-1.5 text-xs font-medium text-muted-foreground">Checks</h4>
              {result.checks.length ? (
                <ul className="flex flex-col gap-2">
                  {result.checks.map((check, index) => (
                    <li key={`${check.command}:${index}`} className="text-xs">
                      <span
                        className={
                          check.result === "failed" ? "text-destructive" : "text-muted-foreground"
                        }
                      >
                        {check.result === "not-run"
                          ? "Not run"
                          : check.verified
                            ? check.result === "passed"
                              ? "Verified passed"
                              : "Verified failed"
                            : `Reported ${check.result}; not independently verified`}
                      </span>
                      <code className="mt-0.5 block whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {check.command}
                      </code>
                      {check.note && <p className="mt-0.5 text-muted-foreground">{check.note}</p>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No executed checks recorded in this report.
                </p>
              )}
            </div>
            {[
              { title: "Approach and decisions", items: result.decisions },
              { title: "Risks", items: result.risks },
              { title: "Unfinished", items: result.unfinished },
            ]
              .filter((section) => section.items.length)
              .map((section) => (
                <div key={section.title}>
                  <h4 className="mb-1 text-xs font-medium text-muted-foreground">
                    {section.title}
                  </h4>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-ui">
                    {section.items.map((item, index) => (
                      <li key={`${index}:${item}`} className="[overflow-wrap:anywhere]">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </div>
        );
      })}
    </section>
  );
}
