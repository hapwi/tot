import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, GitBranch, RefreshCw } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { ChangeTarget, ChangeScope } from "@/lib/workbench";
import { workspaceQuery } from "@/lib/workbench";
import { Segmented } from "./segmented";
import type { Project } from "@/lib/api";
import type { ProjectChanges } from "@/lib/workbench-bridge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  DiffView,
  LoadError,
  Loading,
  Notice,
  ReferenceButton,
  RovingList,
  useWorkbenchJson,
} from "./code-view";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60";

const statuses: Record<string, { glyph: string; tone: string }> = {
  modified: { glyph: "M", tone: "text-primary" },
  added: { glyph: "A", tone: "text-emerald-600 dark:text-emerald-400" },
  deleted: { glyph: "D", tone: "text-destructive" },
  renamed: { glyph: "R", tone: "text-primary" },
  copied: { glyph: "C", tone: "text-primary" },
  untracked: { glyph: "U", tone: "text-muted-foreground" },
  conflicted: { glyph: "!", tone: "text-amber-600 dark:text-amber-400" },
};

function Glyph({ status }: { status: string }) {
  const known = statuses[status];
  return (
    <span
      className={cn(
        "w-5 shrink-0 text-center text-xs font-medium",
        known?.tone ?? "text-muted-foreground",
      )}
      title={status}
    >
      <span aria-hidden>{known?.glyph ?? status}</span>
      {known ? <span className="sr-only">{status}</span> : null}
    </span>
  );
}

function PathLabel({ path }: { path: string }) {
  const slash = path.lastIndexOf("/") + 1;
  return (
    <span className="min-w-0 truncate">
      <span className="text-muted-foreground">{path.slice(0, slash)}</span>
      {path.slice(slash)}
    </span>
  );
}

function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={focusRing}
      aria-label="Refresh changes"
      title="Refresh"
      onClick={onClick}
    >
      <RefreshCw className={cn(loading && "animate-spin motion-reduce:animate-none")} />
    </Button>
  );
}

type Loaded = ReturnType<typeof useWorkbenchJson<ProjectChanges>>;

function DiffBody({ file, detail, status }: { file: string; detail: Loaded; status?: string }) {
  if (detail.error !== undefined)
    return <LoadError message={detail.error} onRetry={detail.reload} />;
  if (!detail.data) return <Loading />;
  return (
    <>
      {detail.data.truncated ? <Notice>This diff is large, so it is shortened.</Notice> : null}
      {detail.data.binary ? (
        <Notice>Binary file changes. Open Files to inspect the current file.</Notice>
      ) : detail.data.diff ? (
        <DiffView path={file} diff={detail.data.diff} label={`Changes to ${file}`} />
      ) : (
        <Notice>
          {status
            ? "There is no textual diff for this file."
            : "This file no longer has local changes."}
        </Notice>
      )}
    </>
  );
}

function ChangeDetail({
  project,
  file,
  detail,
  scopeControl,
  onSelect,
  onOpenFile,
  onReference,
}: {
  project: Project;
  file: string;
  detail: Loaded;
  scopeControl: ReactNode;
  onSelect: (file: string | null) => void;
  onOpenFile: (path: string) => void;
  onReference: (text: string) => void;
}) {
  const status = detail.data?.files.find((entry) => entry.path === file)?.status;
  return (
    <div
      data-work-area-ready={Boolean(detail.data && !detail.error)}
      className="flex h-full min-h-0 min-w-0 flex-col text-ui"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <Button
          variant="ghost"
          size="sm"
          className={cn("text-ui", focusRing)}
          onClick={() => onSelect(null)}
        >
          <ArrowLeft data-icon="inline-start" />
          All changes
        </Button>
        <span className="ml-auto" />
        {scopeControl}
        <RefreshButton loading={detail.loading} onClick={detail.reload} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 px-2 py-1.5">
        <span className="flex min-w-0 flex-1 basis-40 items-center gap-2 px-1">
          {status ? <Glyph status={status} /> : null}
          <PathLabel path={file} />
        </span>
        <Button
          variant="ghost"
          size="sm"
          className={cn("text-ui", focusRing)}
          disabled={status === "deleted"}
          onClick={() => onOpenFile(file)}
        >
          Open file
        </Button>
        <ReferenceButton onClick={() => onReference(`\`${file}\` in ${project.title}`)} />
      </div>
      <DiffBody file={file} detail={detail} status={status} />
    </div>
  );
}

function ChangeSummary({ data, scope }: { data: ProjectChanges | undefined; scope: ChangeScope }) {
  if (!data) return <span className="text-muted-foreground">Changes</span>;
  const range =
    scope === "branch"
      ? `${data.baseRef ?? "Base"} → ${data.headRef ?? "HEAD"}`
      : "Staged, unstaged and untracked";
  return (
    <>
      <span className="min-w-0 truncate font-medium">{data.branch || "This checkout"}</span>
      <span
        title={
          data.generatedAt
            ? `${range} · Updated ${new Date(data.generatedAt).toLocaleTimeString()}`
            : undefined
        }
        className="shrink-0 text-muted-foreground"
      >
        {data.files.length} {data.files.length === 1 ? "file" : "files"}
      </span>
    </>
  );
}

function ChangedFiles({
  data,
  scope,
  onSelect,
}: {
  data: ProjectChanges;
  scope: ChangeScope;
  onSelect: (file: string | null) => void;
}) {
  if (!data.files.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            {scope === "branch" ? "No branch changes" : "No uncommitted changes"}
          </EmptyTitle>
          <EmptyDescription>
            {scope === "branch"
              ? "No committed changes from the selected base"
              : "No uncommitted changes"}{" "}
            on {data.branch || "this checkout"}.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      <RovingList
        items={data.files}
        label="Changed files"
        itemKey={(entry) => entry.path}
        renderItem={(entry, row) => (
          <button
            type="button"
            {...row}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-accent",
              focusRing,
            )}
            onClick={() => onSelect(entry.path)}
          >
            <Glyph status={entry.status} />
            <PathLabel path={entry.path} />
            <span className="ml-auto shrink-0 font-mono text-xs tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400">
                {entry.additions == null ? "" : `+${entry.additions}`}
              </span>{" "}
              <span className="text-destructive">
                {entry.deletions == null ? "" : `−${entry.deletions}`}
              </span>
            </span>
            {entry.previousPath ? (
              <span className="min-w-0 shrink-[3] truncate text-muted-foreground">
                from {entry.previousPath}
              </span>
            ) : null}
          </button>
        )}
      />
      {data.truncated ? (
        <Notice>There are many changes, so only part of the list is shown.</Notice>
      ) : null}
    </>
  );
}

function ChangeList({
  list,
  scope,
  scopeControl,
  onSelect,
}: {
  list: Loaded;
  scope: ChangeScope;
  scopeControl: ReactNode;
  onSelect: (file: string | null) => void;
}) {
  return (
    <div
      data-work-area-ready={Boolean(list.data && !list.error)}
      className="flex h-full min-h-0 min-w-0 flex-col text-ui"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3">
        <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <ChangeSummary data={list.data} scope={scope} />
        <span className="ml-auto" />
        {scopeControl}
        <RefreshButton loading={list.loading} onClick={list.reload} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.error !== undefined ? (
          <LoadError message={list.error} onRetry={list.reload} />
        ) : list.data ? (
          <ChangedFiles data={list.data} scope={scope} onSelect={onSelect} />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}

export function ProjectChangesView({
  project,
  file,
  onSelect,
  onOpenFile,
  onReference,
  target,
  scope,
  onScope,
}: {
  project: Project;
  target: ChangeTarget;
  scope: ChangeScope;
  onScope: (scope: ChangeScope) => void;
  file: string | null;
  onSelect: (file: string | null) => void;
  onOpenFile: (path: string) => void;
  onReference: (text: string) => void;
}) {
  const url = `/api/workbench/changes?${workspaceQuery(project.id, target)}&scope=${scope}`;
  // Both stay mounted here so returning to the list shows its last result while it refreshes.
  const list = useWorkbenchJson<ProjectChanges>(file === null ? url : null);
  const detail = useWorkbenchJson<ProjectChanges>(
    file !== null ? `${url}&path=${encodeURIComponent(file)}` : null,
  );

  const fallback = useRef(new Set<string>());
  const targetStamp = `${project.id}:${target.kind === "thread" ? target.threadId : "checkout"}`;
  useEffect(() => {
    // An initial thread Changes entry can refer to committed branch work. Make that
    // one-time fallback visible in the scope selector; never fall back on errors.
    if (
      target.kind === "thread" &&
      scope === "working-tree" &&
      list.data?.files.length === 0 &&
      !fallback.current.has(targetStamp)
    ) {
      fallback.current.add(targetStamp);
      onScope("branch");
    }
  }, [target.kind, targetStamp, scope, list.data, onScope]);
  const scopeControl = (
    <Segmented
      value={scope}
      label="Changes scope"
      options={[
        { value: "working-tree", label: "Uncommitted" },
        { value: "branch", label: "Branch" },
      ]}
      onChange={(value) => {
        fallback.current.add(targetStamp);
        onScope(value);
      }}
    />
  );
  if (file !== null)
    return (
      <ChangeDetail
        project={project}
        file={file}
        detail={detail}
        scopeControl={scopeControl}
        onSelect={onSelect}
        onOpenFile={onOpenFile}
        onReference={onReference}
      />
    );
  return <ChangeList list={list} scope={scope} scopeControl={scopeControl} onSelect={onSelect} />;
}
