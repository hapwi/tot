import { ChevronDownIcon, ExternalLinkIcon, GitPullRequestIcon } from "@/components/icons";
import type { PullRequest } from "@/lib/api";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

function prTitle(pr: PullRequest) {
  return pr.title ?? `${pr.repository} #${pr.number}`;
}

function stateLabel(pr: PullRequest) {
  const state = pr.state ?? "State unknown";
  return pr.isDraft && pr.state === "open" ? `${state} · draft` : state;
}

function stateTone(pr: PullRequest) {
  if (pr.state === "merged") return "text-(--tot-settled)";
  if (pr.state === "open" && !pr.isDraft) return "text-foreground";
  return "text-muted-foreground";
}

function sourceLabel(pr: PullRequest) {
  return pr.source === "github_live" ? "Verified on GitHub" : "Saved state";
}

function checkSummary(checks: PullRequest["checks"]) {
  if (!checks) return "Checks unavailable";
  const failed = checks.failed ? ` · ${checks.failed} failed` : "";
  const pending = checks.pending ? ` · ${checks.pending} pending` : "";
  return `${checks.passed}/${checks.total} checks passed${failed}${pending}`;
}

function PullRequestBranches({ pr }: { pr: PullRequest }) {
  if (!pr.headBranch && !pr.baseBranch) return null;
  return (
    <p className="mt-2 break-all text-xs text-muted-foreground">
      {pr.headBranch ?? "?"} → {pr.baseBranch ?? "?"}
    </p>
  );
}

function PullRequestChecks({ pr }: { pr: PullRequest }) {
  return (
    <Collapsible className="mt-2 text-xs text-muted-foreground">
      <CollapsibleTrigger className="flex items-center gap-1 py-1">
        {checkSummary(pr.checks)}
        <ChevronDownIcon className="size-3" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1 pt-1">
        <span>Review: {pr.review?.replaceAll("_", " ").toLowerCase() ?? "unavailable"}</span>
        <span>
          Merge status: {pr.mergeState?.replaceAll("_", " ").toLowerCase() ?? "unavailable"}
        </span>
        <span>Read {new Date(pr.checkedAt).toLocaleString()}</span>
        {pr.error && <span>{pr.error}</span>}
      </CollapsibleContent>
    </Collapsible>
  );
}

// T3 ThreadPullRequestsMiniList identity/state presentation, expanded for chat.
export function PullRequestCard({ pr }: { pr: PullRequest }) {
  return (
    <article aria-label={`Pull request ${pr.repository} #${pr.number}`} className="tot-card p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn("tot-card-tile size-8", stateTone(pr))}>
          <GitPullRequestIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-start gap-2 text-sm font-medium hover:underline"
          >
            <span className="min-w-0 break-words">{prTitle(pr)}</span>
            <ExternalLinkIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
          </a>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {pr.host} · {pr.repository} #{pr.number}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className={cn("tot-status-chip capitalize before:hidden", stateTone(pr))}>
              {stateLabel(pr)}
            </span>
            <span className="text-muted-foreground">{sourceLabel(pr)}</span>
          </div>
          <PullRequestBranches pr={pr} />
          <PullRequestChecks pr={pr} />
        </div>
      </div>
    </article>
  );
}
