import { useState } from "react";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import type {
  CheckStatus,
  ChecksSummary,
  PullRequestStatus,
  ReviewDecision,
} from "../../../../src/github-pull-requests";

export const statusTone: Record<PullRequestStatus, string> = {
  open: "text-(--tot-settled)",
  draft: "text-muted-foreground",
  merged: "text-violet-600 dark:text-violet-400",
  closed: "text-destructive",
};

const statusLabel: Record<PullRequestStatus, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

export function StatusIcon({ status, className }: { status: PullRequestStatus; className?: string }) {
  const Icon =
    status === "merged"
      ? GitMergeIcon
      : status === "closed"
        ? GitPullRequestClosedIcon
        : status === "draft"
          ? GitPullRequestDraftIcon
          : GitPullRequestIcon;
  return <Icon aria-hidden className={cn("size-4 shrink-0", statusTone[status], className)} />;
}

export function StatusPill({ status }: { status: PullRequestStatus }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
        status === "open" && "border-(--tot-settled)/30 bg-(--tot-settled)/10",
        status === "merged" && "border-violet-500/30 bg-violet-500/10",
        status === "closed" && "border-destructive/30 bg-destructive/10",
        status === "draft" && "border-border bg-muted",
        statusTone[status],
      )}
    >
      <StatusIcon status={status} className="size-3.5" />
      {statusLabel[status]}
    </span>
  );
}

export function Avatar({ login, avatarUrl, className }: {
  login: string | null | undefined;
  avatarUrl?: string | null;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const src = avatarUrl === undefined && login && !login.endsWith("[bot]")
    ? `https://github.com/${encodeURIComponent(login)}.png?size=64`
    : avatarUrl;
  const name = login ?? "?";
  const base = cn(
    "inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-[10px] font-semibold uppercase text-muted-foreground ring-1 ring-border",
    className,
  );
  if (!src || failedUrl === src)
    return (
      <span aria-hidden className={base}>
        {name.replace(/\[bot\]$/, "").slice(0, 2)}
      </span>
    );
  return (
    <img
      alt=""
      src={src}
      className={cn(base, "object-cover")}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailedUrl(src)}
    />
  );
}

export function CheckIcon({ status, className }: { status: CheckStatus; className?: string }) {
  if (status === "success")
    return <CircleCheckIcon aria-hidden className={cn("size-4 text-(--tot-settled)", className)} />;
  if (status === "failure")
    return <CircleXIcon aria-hidden className={cn("size-4 text-destructive", className)} />;
  if (status === "pending")
    return (
      <CircleDashedIcon
        aria-hidden
        className={cn("size-4 animate-spin text-(--tot-waiting) [animation-duration:3s] motion-reduce:animate-none", className)}
      />
    );
  return <CircleDashedIcon aria-hidden className={cn("size-4 text-muted-foreground", className)} />;
}

export function checksStatus(checks: ChecksSummary): CheckStatus | null {
  if (!checks.total) return null;
  if (checks.failed) return "failure";
  if (checks.pending) return "pending";
  return "success";
}

export function checksText(checks: ChecksSummary) {
  if (!checks.total) return "No checks";
  if (checks.failed) return `${checks.failed} of ${checks.total} checks failed`;
  if (checks.pending) return `${checks.pending} of ${checks.total} checks running`;
  return `All ${checks.total} checks passed`;
}

export function ReviewBadge({ review }: { review: ReviewDecision }) {
  if (!review) return null;
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        review === "approved" && "bg-(--tot-settled)/12 text-(--tot-settled)",
        review === "changes-requested" && "bg-destructive/12 text-destructive",
        review === "review-required" && "bg-(--tot-waiting)/12 text-(--tot-waiting)",
      )}
    >
      {review === "approved"
        ? "Approved"
        : review === "changes-requested"
          ? "Changes requested"
          : "Review required"}
    </span>
  );
}

export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
      <span className="text-(--tot-settled)">+{additions.toLocaleString()}</span>
      <span className="text-destructive">−{deletions.toLocaleString()}</span>
    </span>
  );
}

export function BranchChip({ name }: { name: string }) {
  return (
    <code
      title={name}
      className="inline-block max-w-[16rem] truncate rounded-md bg-muted px-1.5 py-0.5 align-middle font-mono text-[11px] text-foreground/80"
    >
      {name}
    </code>
  );
}
