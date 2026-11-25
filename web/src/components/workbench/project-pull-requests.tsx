import { useEffect, useState } from "react";

import { GitPullRequestIcon, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { getJson } from "@/lib/api";
import type { readRegisteredProjectPullRequests } from "../../../../src/chat/project-pull-requests";
import { LocalBrowserLink } from "./local-navigation";
import { useSurfaceActive } from "./surface-active";
import { SurfaceState } from "./surface-state";

type Page = Awaited<ReturnType<typeof readRegisteredProjectPullRequests>>;
type Entry = Page["pullRequests"][number];
const filters = [
  ["open", "Open"],
  ["merged", "Merged"],
  ["closed", "Closed"],
  ["all", "All"],
] as const;
type Filter = (typeof filters)[number][0];

export function ProjectPullRequestsView({ projectId }: { projectId: string }) {
  const [filter, setFilter] = useState<Filter>("open");
  const [refresh, setRefresh] = useState(0);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div
          className="flex flex-wrap items-center gap-0.5"
          role="group"
          aria-label="Pull request state"
        >
          {filters.map(([value, label]) => (
            <Button
              key={value}
              type="button"
              variant={filter === value ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Refresh pull requests"
          onClick={() => setRefresh((value) => value + 1)}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <PullRequestRows key={`${filter}:${refresh}`} projectId={projectId} filter={filter} />
    </div>
  );
}

const keyOf = (entry: Entry) => `${entry.host}/${entry.repository}#${entry.number}`;

function PullRequestRows({ projectId, filter }: { projectId: string; filter: Filter }) {
  const active = useSurfaceActive();
  const [request, setRequest] = useState({ cursors: "", retry: 0 });
  const [result, setResult] = useState<{
    request?: typeof request;
    page?: Page;
    entries: Entry[];
    error?: string;
  }>({ entries: [] });
  const busy = result.request !== request;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ projectId, state: filter });
    if (request.cursors) query.set("cursors", request.cursors);
    void getJson<Page>(`/api/workbench/pull-requests?${query}`, { signal: controller.signal })
      .then((page) => {
        if (controller.signal.aborted) return;
        setResult((current) => ({
          request,
          page,
          entries: [
            ...new Map(
              [...current.entries, ...page.pullRequests].map((entry) => [keyOf(entry), entry]),
            ).values(),
          ],
        }));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult((current) => ({
            ...current,
            request,
            error: error instanceof Error ? error.message : "Couldn’t load pull requests.",
          }));
      });
    return () => controller.abort();
  }, [active, projectId, filter, request]);

  const { page: available, entries, error } = result;
  const issues = [
    ...new Set([
      ...(available?.errors.map(({ message }) => message) ?? []),
      ...(available?.providers
        .filter(({ configured }) => !configured)
        .map(({ host, detail }) => detail || `Tot couldn’t read pull requests from ${host}.`) ??
        []),
      ...(available?.coverageIssues ?? []),
    ]),
  ];
  const next = error ? undefined : available?.nextCursors;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {issues.map((issue) => (
        <SurfaceState key={issue} kind="limited">
          {issue}
        </SurfaceState>
      ))}
      {entries.length > 0 && (
        <ul aria-label="Project pull requests" className="divide-y divide-border px-2">
          {entries.map((entry) => (
            <li key={keyOf(entry)}>
              <PullRequestRow entry={entry} />
            </li>
          ))}
        </ul>
      )}
      {busy ? (
        <SurfaceState kind="loading" label="Loading pull requests…" />
      ) : error ? (
        <SurfaceState
          kind="error"
          message={error}
          onRetry={() => setRequest((current) => ({ ...current, retry: current.retry + 1 }))}
        />
      ) : (
        !entries.length &&
        !issues.length && (
          <SurfaceState
            kind="empty"
            title={
              !available?.providers.length
                ? "No pull request provider"
                : filter === "all"
                  ? "No pull requests"
                  : `No ${filter} pull requests`
            }
            description={
              !available?.providers.length
                ? "This project needs a supported Git remote to show pull requests."
                : undefined
            }
          />
        )
      )}
      {!busy && next && Object.keys(next).length > 0 && (
        <div className="px-3 py-2">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setRequest({ cursors: JSON.stringify(next), retry: 0 })}
          >
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}

function PullRequestRow({ entry }: { entry: Entry }) {
  const state =
    entry.state === "open" && entry.isDraft
      ? "Draft"
      : entry.state === "merged"
        ? "Merged"
        : entry.state === "closed"
          ? "Closed"
          : "Open";
  const contents = (
    <>
      <GitPullRequestIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium" title={entry.title}>
          {entry.title}
        </span>
        <span
          className="block truncate text-xs text-muted-foreground"
          title={`${entry.headBranch} → ${entry.baseBranch}`}
        >
          #{entry.number} · {entry.headBranch} → {entry.baseBranch}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{state}</span>
    </>
  );
  const className = "flex items-start gap-2 rounded-md px-2 py-2 text-foreground";
  return /^https?:\/\//i.test(entry.url) ? (
    <LocalBrowserLink
      href={entry.url}
      className={`${className} hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {contents}
    </LocalBrowserLink>
  ) : (
    <div className={className}>{contents}</div>
  );
}
