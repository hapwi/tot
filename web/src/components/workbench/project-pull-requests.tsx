import { useEffect, useState } from "react";

import { RefreshCwIcon, SearchIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/lib/api";
import { cn } from "@/lib/utils";
import type {
  PullRequestFilter,
  PullRequestList,
  PullRequestSummary,
} from "../../../../src/github-pull-requests";
import { useWorkbenchJson } from "./code-view";
import { PullRequestDetailView } from "./pull-request-detail";
import {
  Avatar,
  CheckIcon,
  checksStatus,
  checksText,
  DiffStat,
  ReviewBadge,
  StatusIcon,
} from "./pull-request-parts";
import { Segmented } from "./segmented";
import { useSurfaceActive } from "./surface-active";
import { SurfaceState } from "./surface-state";

const filters: { value: PullRequestFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];
const PAGE = 30;
const FILTER_CACHE_MS = 30_000;

/** Tot's own pull request browser: a list that opens each pull request inside the app. */
export function ProjectPullRequestsView({ projectId }: { projectId: string }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [filter, setFilter] = useState<PullRequestFilter>("open");
  const [search, setSearch] = useState("");
  return selected !== null ? (
    <PullRequestDetailView
      projectId={projectId}
      number={selected}
      onBack={() => setSelected(null)}
    />
  ) : (
    <PullRequestListView
      projectId={projectId}
      filter={filter}
      onFilter={setFilter}
      search={search}
      onSearch={setSearch}
      onOpen={setSelected}
    />
  );
}

function PullRequestListView({
  projectId,
  filter,
  onFilter,
  search,
  onSearch,
  onOpen,
}: {
  projectId: string;
  filter: PullRequestFilter;
  onFilter: (filter: PullRequestFilter) => void;
  search: string;
  onSearch: (search: string) => void;
  onOpen: (number: number) => void;
}) {
  const active = useSurfaceActive();
  const [draft, setDraft] = useState(search);
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    const timer = setTimeout(() => onSearch(draft.trim()), 350);
    return () => clearTimeout(timer);
  }, [draft, onSearch]);
  const query = new URLSearchParams({ projectId, state: filter, limit: String(limit) });
  if (search) query.set("search", search);
  const resultKey = JSON.stringify([filter, search]);
  const { data, error, loading, reload } = useWorkbenchJson<PullRequestList>(
    active ? `/api/workbench/github/pull-requests?${query}` : null,
    search || limit !== PAGE ? 0 : FILTER_CACHE_MS,
  );
  const [shown, setShown] = useState<{ key: string; list: PullRequestList } | null>(null);
  useEffect(() => {
    if (data) setShown({ key: resultKey, list: data });
  }, [data, resultKey]);
  const list = data ?? (loading && shown?.key === resultKey ? shown.list : null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Segmented
            value={filter}
            label="Pull request state"
            options={filters}
            onChange={(value) => {
              setLimit(PAGE);
              onFilter(value);
            }}
          />
          <div className="ml-auto flex items-center gap-1">
            {list?.repository && (
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {list.repository}
              </span>
            )}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="Refresh pull requests"
              title="Refresh"
              onClick={reload}
            >
              <RefreshCwIcon className={cn(loading && "animate-spin motion-reduce:animate-none")} />
            </Button>
          </div>
        </div>
        <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 text-ui focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
          <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search titles, authors, labels…"
            aria-label="Search pull requests"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
          {draft && (
            <button
              type="button"
              aria-label="Clear search"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setDraft("")}
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </label>
      </div>
      <div aria-busy={loading} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {error ? (
          <SurfaceState kind="error" message={error} onRetry={reload} />
        ) : !list ? (
          <SurfaceState kind="loading" label="Loading pull requests…" />
        ) : list.pullRequests.length === 0 ? (
          <SurfaceState
            kind="empty"
            title={search ? "No matching pull requests" : filter === "all" ? "No pull requests" : `No ${filter} pull requests`}
            description={search ? "Try a different search." : undefined}
          />
        ) : (
          <ul aria-label="Pull requests" className={cn("flex flex-col p-1.5", loading && "opacity-70")}>
            {list.pullRequests.map((pr) => (
              <li key={pr.number}>
                <PullRequestRow pr={pr} onOpen={() => onOpen(pr.number)} />
              </li>
            ))}
          </ul>
        )}
        {list?.hasMore && !error && (
          <div className="px-3 pb-3">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={loading}
              onClick={() => setLimit((value) => value + PAGE)}
            >
              {loading ? "Loading…" : "Show more"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function PullRequestRow({ pr, onOpen }: { pr: PullRequestSummary; onOpen: () => void }) {
  const checks = checksStatus(pr.checks);
  const when =
    pr.status === "merged" && pr.mergedAt
      ? `merged ${relativeTime(pr.mergedAt)}`
      : pr.status === "closed" && pr.closedAt
        ? `closed ${relativeTime(pr.closedAt)}`
        : `updated ${relativeTime(pr.updatedAt)}`;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <StatusIcon status={pr.status} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-ui font-medium text-foreground" title={pr.title}>
            {pr.title}
          </span>
          {pr.labels.slice(0, 2).map((label) => (
            <span
              key={label.name}
              className="hidden shrink-0 rounded-full border border-border px-1.5 text-[10px] leading-4 text-muted-foreground md:inline"
            >
              {label.name}
            </span>
          ))}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Avatar login={pr.author?.login} avatarUrl={pr.author?.avatarUrl ?? null} className="size-4 text-[8px]" />
          <span className="truncate">
            #{pr.number} · {pr.author?.login ?? "unknown"} · {when}
          </span>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1.5">
        <span className="flex items-center gap-1.5">
          <ReviewBadge review={pr.review} />
          {checks && (
            <span title={checksText(pr.checks)} className="inline-flex">
              <CheckIcon status={checks} className="size-3.5" />
              <span className="sr-only">{checksText(pr.checks)}</span>
            </span>
          )}
        </span>
        <DiffStat additions={pr.additions} deletions={pr.deletions} />
      </span>
    </button>
  );
}
