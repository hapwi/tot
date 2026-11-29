import { useMemo, useState, type ReactNode } from "react";

import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  GitCommitIcon,
  GitMergeIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
} from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { post, relativeTime } from "@/lib/api";
import { cn } from "@/lib/utils";
import type {
  Check,
  MergeMethod,
  PullRequestDetail,
  TimelineEntry,
} from "../../../../src/github-pull-requests";
import { DiffView, useWorkbenchJson } from "./code-view";
import { LocalBrowserLink } from "./local-navigation";
import {
  Avatar,
  BranchChip,
  CheckIcon,
  checksStatus,
  checksText,
  DiffStat,
  ReviewBadge,
  StatusPill,
} from "./pull-request-parts";
import { SurfaceState } from "./surface-state";

type Tab = "conversation" | "files" | "checks" | "commits";
const methodLabel: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

export function PullRequestDetailView({
  projectId,
  number,
  onBack,
}: {
  projectId: string;
  number: number;
  onBack: () => void;
}) {
  const query = new URLSearchParams({ projectId, number: String(number) });
  const loaded = useWorkbenchJson<PullRequestDetail>(`/api/workbench/github/pull-request?${query}`);
  // An action returns the refreshed pull request; show it without another round trip.
  const [updated, setUpdated] = useState<PullRequestDetail | null>(null);
  const pr = updated && loaded.data && updated.updatedAt >= loaded.data.updatedAt ? updated : loaded.data;
  const [tab, setTab] = useState<Tab>("conversation");
  const [file, setFile] = useState<string | null>(null);
  const refresh = () => {
    setUpdated(null);
    loaded.reload();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeftIcon data-icon="inline-start" />
          Pull requests
        </Button>
        <span className="ml-auto" />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh pull request"
          title="Refresh"
          onClick={refresh}
        >
          <RefreshCwIcon className={cn(loaded.loading && "animate-spin motion-reduce:animate-none")} />
        </Button>
        {pr?.url && (
          <LocalBrowserLink
            href={pr.url}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            GitHub
            <ExternalLinkIcon aria-hidden className="size-3" />
          </LocalBrowserLink>
        )}
      </div>
      {pr && file !== null ? (
        <FilePane pr={pr} projectId={projectId} path={file} onSelect={setFile} />
      ) : loaded.error && !pr ? (
        <SurfaceState kind="error" message={loaded.error} onRetry={refresh} />
      ) : !pr ? (
        <SurfaceState kind="loading" label={`Loading #${number}…`} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <Header pr={pr} />
          <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="gap-0">
            <div className="sticky top-0 z-10 border-b border-border bg-background/95 px-4 backdrop-blur">
              <TabsList variant="line" className="h-9">
                <TabsTrigger value="conversation">
                  <MessageSquareTextIcon data-icon="inline-start" />
                  Conversation
                  <Count value={pr.timeline.filter((entry) => entry.kind !== "commit").length} />
                </TabsTrigger>
                <TabsTrigger value="files">
                  <FileDiffIcon data-icon="inline-start" />
                  Files
                  <Count value={pr.changedFiles} />
                </TabsTrigger>
                <TabsTrigger value="checks">
                  <CircleCheckIcon data-icon="inline-start" />
                  Checks
                  <Count value={pr.checks.total} />
                </TabsTrigger>
                <TabsTrigger value="commits">
                  <GitCommitIcon data-icon="inline-start" />
                  Commits
                  <Count value={pr.commits.length} />
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="conversation" className="px-4 py-4">
              <Conversation pr={pr} projectId={projectId} onUpdated={setUpdated} />
            </TabsContent>
            <TabsContent value="files" className="px-3 py-3">
              <Files pr={pr} onOpen={setFile} />
            </TabsContent>
            <TabsContent value="checks" className="px-4 py-3">
              <Checks checks={pr.checkRuns} />
            </TabsContent>
            <TabsContent value="commits" className="px-4 py-3">
              <Commits pr={pr} />
            </TabsContent>
          </Tabs>
        </div>
      )}
    </div>
  );
}

function Count({ value }: { value: number }) {
  return (
    <span className="rounded-full bg-muted px-1.5 text-[10px] leading-4 tabular-nums text-muted-foreground">
      {value}
    </span>
  );
}

function Header({ pr }: { pr: PullRequestDetail }) {
  const checks = checksStatus(pr.checks);
  return (
    <header className="flex flex-col gap-3 px-4 pt-4 pb-3">
      <h2 className="text-lg leading-snug font-semibold text-balance text-foreground">
        {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
      </h2>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
        <StatusPill status={pr.status} />
        <Avatar login={pr.author?.login} className="size-5" />
        <span className="font-medium text-foreground">{pr.author?.login ?? "Someone"}</span>
        <span>
          {pr.status === "merged" ? "merged" : "wants to merge"} {pr.commits.length}{" "}
          {pr.commits.length === 1 ? "commit" : "commits"} into
        </span>
        <BranchChip name={pr.baseBranch} />
        <span>from</span>
        <BranchChip name={pr.headBranch} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <DiffStat additions={pr.additions} deletions={pr.deletions} />
        <span>
          {pr.changedFiles} {pr.changedFiles === 1 ? "file" : "files"}
        </span>
        {checks && (
          <span className="inline-flex items-center gap-1">
            <CheckIcon status={checks} className="size-3.5" />
            {checksText(pr.checks)}
          </span>
        )}
        <ReviewBadge review={pr.review} />
        {pr.labels.map((label) => (
          <span
            key={label.name}
            className="rounded-full border px-2 py-0.5 text-[11px]"
            style={
              label.color
                ? { borderColor: `#${label.color}66`, backgroundColor: `#${label.color}1f` }
                : undefined
            }
          >
            {label.name}
          </span>
        ))}
      </div>
    </header>
  );
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-xl border border-border bg-card shadow-xs", className)}>
      {children}
    </div>
  );
}

function CommentCard({
  login,
  verb,
  at,
  body,
  tone,
}: {
  login: string | null | undefined;
  verb: string;
  at: string;
  body: string;
  tone?: "approved" | "changes-requested";
}) {
  return (
    <div className="flex gap-3">
      <Avatar login={login} className="mt-0.5 size-7" />
      <Card
        className={cn(
          "min-w-0 flex-1 overflow-hidden",
          tone === "approved" && "border-(--tot-settled)/40",
          tone === "changes-requested" && "border-destructive/40",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{login ?? "Someone"}</span>
          <span>{verb}</span>
          <time dateTime={at} title={new Date(at).toLocaleString()}>
            {relativeTime(at)}
          </time>
        </div>
        <div className="px-3 py-2.5 text-ui">
          {body.trim() ? (
            <Markdown text={body} className="min-w-0 text-ui break-words" />
          ) : (
            <p className="text-muted-foreground italic">No description provided.</p>
          )}
        </div>
      </Card>
    </div>
  );
}

function Event({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 pl-1.5 text-xs text-muted-foreground">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted">
        {icon}
      </span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

function TimelineItem({ entry }: { entry: TimelineEntry }) {
  if (entry.kind === "commit")
    return (
      <Event icon={<GitCommitIcon className="size-3" />}>
        <span className="text-foreground">{entry.headline}</span>{" "}
        <code className="font-mono text-[11px]">{entry.id.slice(0, 7)}</code>
        {entry.author ? ` · ${entry.author}` : ""}
      </Event>
    );
  if (entry.kind === "comment")
    return <CommentCard login={entry.author?.login} verb="commented" at={entry.at} body={entry.body} />;
  const verb =
    entry.state === "approved"
      ? "approved these changes"
      : entry.state === "changes-requested"
        ? "requested changes"
        : entry.state === "dismissed"
          ? "had a review dismissed"
          : "reviewed";
  if (!entry.body.trim())
    return (
      <Event
        icon={
          entry.state === "approved" ? (
            <CircleCheckIcon className="size-3 text-(--tot-settled)" />
          ) : entry.state === "changes-requested" ? (
            <CircleXIcon className="size-3 text-destructive" />
          ) : (
            <MessageSquareTextIcon className="size-3" />
          )
        }
      >
        <span className="font-medium text-foreground">{entry.author?.login ?? "Someone"}</span> {verb}{" "}
        {relativeTime(entry.at)}
      </Event>
    );
  return (
    <CommentCard
      login={entry.author?.login}
      verb={verb}
      at={entry.at}
      body={entry.body}
      tone={entry.state === "approved" || entry.state === "changes-requested" ? entry.state : undefined}
    />
  );
}

function Conversation({
  pr,
  projectId,
  onUpdated,
}: {
  pr: PullRequestDetail;
  projectId: string;
  onUpdated: (pr: PullRequestDetail) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const act = async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    setError(null);
    try {
      onUpdated(
        await post<PullRequestDetail>("/api/workbench/github/pull-request/action", {
          projectId,
          number: pr.number,
          ...body,
        }),
      );
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "GitHub didn’t accept that.");
      return false;
    } finally {
      setBusy(null);
    }
  };
  const live = pr.status === "open" || pr.status === "draft";
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <CommentCard login={pr.author?.login} verb="opened this" at={pr.createdAt} body={pr.body} />
      {pr.timeline.map((entry) => (
        <TimelineItem key={`${entry.kind}:${entry.id}`} entry={entry} />
      ))}
      {live && pr.canWrite && <MergeBox pr={pr} busy={busy} act={act} />}
      {pr.status === "merged" && (
        <Card className="flex items-center gap-3 border-violet-500/30 bg-violet-500/5 px-4 py-3">
          <GitMergeIcon className="size-5 text-violet-600 dark:text-violet-400" />
          <div className="text-sm">
            <p className="font-medium">Merged</p>
            {pr.mergedAt && (
              <p className="text-xs text-muted-foreground">
                {relativeTime(pr.mergedAt)} into <BranchChip name={pr.baseBranch} />
              </p>
            )}
          </div>
        </Card>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {pr.canWrite && (
        <form
          className="flex gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (comment.trim())
              void act("comment", { action: "comment", body: comment }).then((ok) => {
                if (ok) setComment("");
              });
          }}
        >
          <Avatar login={null} className="invisible mt-0.5 size-7" />
          <Card className="min-w-0 flex-1 p-2">
            <Textarea
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Leave a comment"
              aria-label="Comment"
              className="min-h-20 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
              {live && pr.status !== "draft" && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void act("approve", { action: "approve", body: comment }).then((ok) => ok && setComment(""))}
                  >
                    <CircleCheckIcon data-icon="inline-start" />
                    Approve
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null || !comment.trim()}
                    title={comment.trim() ? undefined : "Explain what needs to change"}
                    onClick={() =>
                      void act("request-changes", { action: "request-changes", body: comment }).then(
                        (ok) => ok && setComment(""),
                      )
                    }
                  >
                    Request changes
                  </Button>
                </>
              )}
              <Button type="submit" size="sm" disabled={busy !== null || !comment.trim()}>
                {busy === "comment" ? "Commenting…" : "Comment"}
              </Button>
            </div>
          </Card>
        </form>
      )}
    </div>
  );
}

function MergeBox({
  pr,
  busy,
  act,
}: {
  pr: PullRequestDetail;
  busy: string | null;
  act: (name: string, body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [method, setMethod] = useState<MergeMethod>(pr.mergeMethods[0] ?? "squash");
  const [confirming, setConfirming] = useState(false);
  const checks = checksStatus(pr.checks);
  const conflicting = pr.mergeable === "conflicting";
  const blocked = pr.status === "draft" || conflicting || !pr.mergeMethods.length;
  const rows: { ok: boolean | null; title: string; detail?: string }[] = [
    {
      ok: pr.review === "approved" ? true : pr.review === "changes-requested" ? false : null,
      title:
        pr.review === "approved"
          ? "Changes approved"
          : pr.review === "changes-requested"
            ? "Changes requested"
            : pr.review === "review-required"
              ? "Review required"
              : "No review required",
    },
    {
      ok: checks === "success" ? true : checks === "failure" ? false : null,
      title: checksText(pr.checks),
    },
    {
      ok: conflicting ? false : pr.mergeable === "mergeable" ? true : null,
      title: conflicting
        ? "This branch has conflicts"
        : pr.mergeable === "mergeable"
          ? "No conflicts with the base branch"
          : "Checking for conflicts…",
    },
  ];
  return (
    <Card className="overflow-hidden">
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.title} className="flex items-center gap-2.5 px-4 py-2.5 text-sm">
            {row.ok === true ? (
              <CircleCheckIcon className="size-4 text-(--tot-settled)" />
            ) : row.ok === false ? (
              <CircleXIcon className="size-4 text-destructive" />
            ) : (
              <CheckIcon status="neutral" />
            )}
            {row.title}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-4 py-3">
        {pr.status === "draft" ? (
          <Button size="sm" disabled={busy !== null} onClick={() => void act("ready", { action: "ready" })}>
            {busy === "ready" ? "Marking ready…" : "Ready for review"}
          </Button>
        ) : confirming ? (
          <>
            <Button
              size="sm"
              className="bg-(--tot-settled) text-white hover:bg-(--tot-settled)/90"
              disabled={busy !== null}
              onClick={() =>
                void act("merge", { action: "merge", method, headSha: pr.headSha }).then(() =>
                  setConfirming(false),
                )
              }
            >
              <GitMergeIcon data-icon="inline-start" />
              {busy === "merge" ? "Merging…" : `Confirm ${methodLabel[method].toLowerCase()}`}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <div className="inline-flex">
            <Button
              size="sm"
              className="rounded-r-none bg-(--tot-settled) text-white hover:bg-(--tot-settled)/90"
              disabled={busy !== null || blocked}
              onClick={() => setConfirming(true)}
            >
              <GitMergeIcon data-icon="inline-start" />
              {methodLabel[method]}
            </Button>
            {pr.mergeMethods.length > 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    aria-label="Choose merge method"
                    className="rounded-l-none border-l border-white/20 bg-(--tot-settled) px-1.5 text-white hover:bg-(--tot-settled)/90"
                    disabled={busy !== null || blocked}
                  >
                    <ChevronDownIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {pr.mergeMethods.map((option) => (
                    <DropdownMenuItem key={option} onSelect={() => setMethod(option)}>
                      {methodLabel[option]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
        <span className="ml-auto flex gap-1">
          {pr.status === "open" && (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act("draft", { action: "draft" })}>
              Convert to draft
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act("close", { action: "close" })}>
            {busy === "close" ? "Closing…" : "Close"}
          </Button>
        </span>
      </div>
    </Card>
  );
}

/** Splits a multi-file unified diff into one patch per file. */
function splitPatch(patch: string) {
  const parts = patch.split(/^(?=diff --git )/m).filter((part) => part.startsWith("diff --git "));
  return new Map(
    parts.map((part) => {
      const header = part.slice(0, part.indexOf("\n"));
      const path = header.match(/ b\/(.+)$/)?.[1] ?? header;
      return [path, part] as const;
    }),
  );
}

function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
      <span className="text-muted-foreground">{slash >= 0 ? path.slice(0, slash + 1) : ""}</span>
      <span className="font-medium text-foreground">{path.slice(slash + 1)}</span>
    </span>
  );
}

function Files({ pr, onOpen }: { pr: PullRequestDetail; onOpen: (path: string) => void }) {
  if (!pr.files.length) return <SurfaceState kind="empty" title="No changed files" />;
  const largest = Math.max(1, ...pr.files.map((file) => file.additions + file.deletions));
  return (
    <Card className="mx-auto max-w-3xl overflow-hidden">
      <ul aria-label="Changed files" className="divide-y divide-border">
        {pr.files.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => onOpen(file.path)}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
            >
              <FileDiffIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <FilePath path={file.path} />
              <DiffStat additions={file.additions} deletions={file.deletions} />
              <span aria-hidden className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:flex">
                <span
                  className="bg-(--tot-settled)"
                  style={{ width: `${(file.additions / largest) * 100}%` }}
                />
                <span
                  className="bg-destructive"
                  style={{ width: `${(file.deletions / largest) * 100}%` }}
                />
              </span>
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** One file at a time, full height, like Tot's Changes view: one diff viewer and its workers. */
function FilePane({
  pr,
  projectId,
  path,
  onSelect,
}: {
  pr: PullRequestDetail;
  projectId: string;
  path: string;
  onSelect: (path: string | null) => void;
}) {
  const query = new URLSearchParams({ projectId, number: String(pr.number), head: pr.headSha });
  const { data, error, loading, reload } = useWorkbenchJson<{ patch: string }>(
    `/api/workbench/github/pull-request/diff?${query}`,
  );
  const patches = useMemo(() => (data ? splitPatch(data.patch) : null), [data]);
  const index = pr.files.findIndex((file) => file.path === path);
  const file = pr.files[index];
  const patch = patches?.get(path);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
        <Button variant="ghost" size="icon-xs" aria-label="All files" title="All files" onClick={() => onSelect(null)}>
          <ArrowLeftIcon />
        </Button>
        <FilePath path={path} />
        {file && <DiffStat additions={file.additions} deletions={file.deletions} />}
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {index + 1}/{pr.files.length}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Previous file"
          disabled={index <= 0}
          onClick={() => onSelect(pr.files[index - 1]!.path)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Next file"
          disabled={index < 0 || index >= pr.files.length - 1}
          onClick={() => onSelect(pr.files[index + 1]!.path)}
        >
          <ChevronRightIcon />
        </Button>
      </div>
      {error ? (
        <SurfaceState kind="error" message={error} onRetry={reload} />
      ) : loading || !patches ? (
        <SurfaceState kind="loading" label="Loading changes…" />
      ) : patch ? (
        <DiffView key={path} diff={patch} path={path} label={`Changes to ${path}`} />
      ) : (
        <SurfaceState kind="limited">
          GitHub has no text diff for this file. It may be binary, a pure rename or too large.
        </SurfaceState>
      )}
    </div>
  );
}

const checkOrder = { failure: 0, pending: 1, neutral: 2, skipped: 3, success: 4 } as const;

function Checks({ checks }: { checks: Check[] }) {
  if (!checks.length) return <SurfaceState kind="empty" title="No checks on this pull request" />;
  const sorted = [...checks].sort((a, b) => checkOrder[a.status] - checkOrder[b.status]);
  return (
    <Card className="mx-auto max-w-3xl overflow-hidden">
      <ul className="divide-y divide-border">
        {sorted.map((check) => (
          <li key={`${check.workflow}/${check.name}`} className="flex items-center gap-3 px-4 py-2.5">
            <CheckIcon status={check.status} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{check.name}</span>
              {(check.workflow || check.description) && (
                <span className="block truncate text-xs text-muted-foreground">
                  {check.workflow ?? check.description}
                </span>
              )}
            </span>
            {check.url && (
              <LocalBrowserLink
                href={check.url}
                className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Details
              </LocalBrowserLink>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Commits({ pr }: { pr: PullRequestDetail }) {
  if (!pr.commits.length) return <SurfaceState kind="empty" title="No commits" />;
  return (
    <Card className="mx-auto max-w-3xl overflow-hidden">
      <ul className="divide-y divide-border">
        {[...pr.commits].reverse().map((commit) => (
          <li key={commit.sha} className="flex items-center gap-3 px-4 py-2.5">
            <Avatar login={commit.author} className="size-5" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{commit.headline}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {commit.author ?? "Unknown"} · {commit.at ? relativeTime(commit.at) : ""}
              </span>
            </span>
            <code className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {commit.sha.slice(0, 7)}
            </code>
          </li>
        ))}
      </ul>
    </Card>
  );
}
