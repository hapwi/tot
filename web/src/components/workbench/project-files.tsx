import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ArrowLeft, ChevronRight, File, Folder, ExternalLink, RefreshCw } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { ChangeTarget, FileSurface } from "@/lib/workbench";
import { CHECKOUT } from "@/lib/workbench";
import { workspaceQuery } from "@/lib/workbench";
import { SurfaceHeader } from "./surface-header";
import { getJson, type Project } from "@/lib/api";
import type { ProjectEntry, ProjectFile, ProjectFiles } from "@/lib/workbench-bridge";
import { ResourceImage } from "@/hooks/use-resource-url";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { LoadError, Loading, Notice, ReferenceButton, RovingList, SourceView } from "./code-view";
import { useSurfaceActive } from "./surface-active";

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60";

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const FILE_REFRESH_MS = 5000;

function useLiveFileRequest<T>(url: string | null) {
  const active = useSurfaceActive();
  const [reloads, setReloads] = useState(0);
  const [state, setState] = useState<{
    url: string;
    revision: number;
    data?: T;
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (url === null || !active) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const data = await getJson<T>(url, { signal: controller.signal });
        if (!controller.signal.aborted) setState({ url, revision: reloads, data });
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            url,
            revision: reloads,
            error: error instanceof Error ? error.message : "The request failed.",
          });
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, FILE_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [url, reloads, active]);
  const current = url !== null && state?.url === url ? state : null;
  const loading = url !== null && current?.revision !== reloads;
  return {
    data: current?.data,
    error: loading ? undefined : current?.error,
    loading,
    reload: () => setReloads((count) => count + 1),
  };
}

/** The project tab already names the project, so the root shows no path until something is opened. */
function Breadcrumb({
  path,
  file,
  onNavigate,
}: {
  path: string;
  file: string | null;
  onNavigate: (next: { path: string; file: string | null }) => void;
}) {
  const segments = path ? path.split("/") : [];
  const crumbs = [
    { label: "Root", path: "" },
    ...segments.map((label, index) => ({ label, path: segments.slice(0, index + 1).join("/") })),
  ];
  const last = file === null ? crumbs.length - 1 : -1;
  if (!path && file === null) return null;
  return (
    <nav aria-label="Path" className="shrink-0 border-b border-border">
      <ol className="flex h-10 items-center gap-0.5 overflow-x-auto px-2 text-ui whitespace-nowrap">
        {crumbs.map((crumb, index) => (
          <li key={crumb.path} className="flex items-center gap-0.5">
            {index > 0 ? (
              <ChevronRight aria-hidden className="size-3 text-muted-foreground" />
            ) : null}
            {index === last ? (
              <span aria-current="page" className="px-1.5 font-medium">
                {crumb.label}
              </span>
            ) : (
              <button
                type="button"
                className={cn(
                  "h-7 rounded-lg px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground",
                  focusRing,
                )}
                onClick={() => onNavigate({ path: crumb.path, file: null })}
              >
                {crumb.label}
              </button>
            )}
          </li>
        ))}
        {file !== null ? (
          <li className="flex items-center gap-0.5">
            <ChevronRight aria-hidden className="size-3 text-muted-foreground" />
            <span aria-current="page" className="px-1.5 font-medium">
              {baseName(file)}
            </span>
          </li>
        ) : null}
      </ol>
    </nav>
  );
}

function Listing({
  project,
  path,
  onNavigate,
  listing,
  onOpenFile,
}: {
  project: Project;
  path: string;
  onNavigate: (next: { path: string; file: string | null }) => void;
  listing: ProjectFiles;
  onOpenFile?: (path: string) => void;
}) {
  const entries = useMemo(
    () =>
      [...listing.entries].sort((a, b) =>
        a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1,
      ),
    [listing.entries],
  );
  if (!entries.length)
    return (
      <Notice>{path ? "This folder is empty." : `${project.title} has no files here.`}</Notice>
    );
  return (
    <>
      <RovingList
        key={path}
        items={entries}
        label={path || project.title}
        itemKey={(entry: ProjectEntry) => entry.path}
        onParent={path ? () => onNavigate({ path: parentOf(path), file: null }) : undefined}
        renderItem={(entry, row) => (
          <button
            type="button"
            {...row}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-ui hover:bg-accent",
              focusRing,
            )}
            onAuxClick={(event) => {
              if (event.button === 1 && entry.kind === "file") {
                event.preventDefault();
                onOpenFile?.(entry.path);
              }
            }}
            onKeyDown={(event) => {
              if (
                (event.metaKey || event.ctrlKey) &&
                event.key === "Enter" &&
                entry.kind === "file"
              ) {
                event.preventDefault();
                onOpenFile?.(entry.path);
              }
            }}
            onClick={() =>
              onNavigate(
                entry.kind === "directory"
                  ? { path: entry.path, file: null }
                  : { path, file: entry.path },
              )
            }
          >
            {entry.kind === "directory" ? (
              <Folder aria-hidden className="size-4 shrink-0 text-primary" />
            ) : (
              <File aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        )}
      />
      {listing.truncated ? (
        <Notice>This folder is large, so only part of it is listed.</Notice>
      ) : null}
    </>
  );
}

function TextPreview({
  project,
  file,
  data,
  target,
  revealLine,
}: {
  project: Project;
  file: string;
  data: ProjectFile;
  target: ChangeTarget;
  revealLine?: number | null | undefined;
}) {
  const name = baseName(file);
  if (/\.(md|markdown|mdown)$/i.test(file) && revealLine == null)
    return (
      <div className="min-h-0 flex-1 overflow-auto p-4" aria-label={`Rendered ${name}`}>
        <Markdown
          text={data.text ?? ""}
          documentContext={{
            projectId: project.id,
            path: file,
            ...(target.kind === "thread" ? { threadId: target.threadId } : {}),
          }}
        />
        {data.truncated && (
          <Notice>This document exceeds the preview limit. Only the beginning is shown.</Notice>
        )}
      </div>
    );
  return (
    <>
      {data.truncated ? <Notice>This file is large, so only the beginning is shown.</Notice> : null}
      {data.text ? (
        <SourceView
          revealLine={revealLine}
          text={data.text}
          path={file}
          label={`Source of ${name}`}
        />
      ) : (
        <Notice>This file is empty.</Notice>
      )}
    </>
  );
}

function Preview({
  project,
  file,
  data,
  target = CHECKOUT,
  revealLine,
}: {
  project: Project;
  file: string;
  data: ProjectFile;
  target?: ChangeTarget;
  revealLine?: number | null;
}) {
  const name = baseName(file);
  if (data.kind === "text")
    return (
      <TextPreview
        project={project}
        file={file}
        data={data}
        target={target}
        revealLine={revealLine}
      />
    );
  if (data.kind === "image") {
    const src =
      data.url ??
      `/api/workbench/content?${workspaceQuery(project.id, target)}&path=${encodeURIComponent(file)}`;
    return (
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <ResourceImage
          src={data.revision ? `${src}&revision=${encodeURIComponent(data.revision)}` : src}
          alt={name}
          className="mx-auto max-h-[70vh] max-w-full object-contain"
        />
      </div>
    );
  }
  return (
    <Notice>
      {name} cannot be previewed{data.mimeType ? ` (${data.mimeType})` : ""}. It is{" "}
      {formatBytes(data.sizeBytes)}.
    </Notice>
  );
}

type Loaded<T> = ReturnType<typeof useLiveFileRequest<T>>;

function RefreshFileButton({ loading, reload }: Pick<Loaded<ProjectFile>, "loading" | "reload">) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={loading ? "Refreshing file" : "Refresh file"}
      title={loading ? "Refreshing file…" : "Refresh file"}
      aria-disabled={loading || undefined}
      className={loading ? "bg-accent text-muted-foreground" : undefined}
      onClick={() => {
        if (!loading) reload();
      }}
    >
      <RefreshCw aria-hidden className={loading ? "motion-safe:animate-spin" : undefined} />
    </Button>
  );
}

function FolderPane({
  project,
  path,
  listing,
  onNavigate,
  onOpenFile,
}: {
  project: Project;
  path: string;
  listing: Loaded<ProjectFiles>;
  onNavigate: (next: { path: string; file: string | null }) => void;
  onOpenFile?: ((path: string) => void) | undefined;
}) {
  return (
    <div
      data-work-area-ready={Boolean(listing.data && !listing.error)}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      {listing.error !== undefined ? (
        <LoadError message={listing.error} onRetry={listing.reload} />
      ) : listing.data ? (
        <Listing
          onOpenFile={onOpenFile}
          project={project}
          path={path}
          onNavigate={onNavigate}
          listing={listing.data}
        />
      ) : (
        <Loading />
      )}
    </div>
  );
}

function FilePane({
  project,
  path,
  file,
  preview,
  target,
  onNavigate,
  onReference,
  onOpenFile,
}: {
  project: Project;
  path: string;
  file: string;
  preview: Loaded<ProjectFile>;
  target: ChangeTarget;
  onNavigate: (next: { path: string; file: string | null }) => void;
  onReference: (text: string) => void;
  onOpenFile?: ((path: string) => void) | undefined;
}) {
  const back = () => onNavigate({ path, file: null });
  const onPreviewKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey && event.key === "ArrowUp") {
      event.preventDefault();
      back();
    }
  };
  return (
    <div
      data-work-area-ready={Boolean(preview.data && !preview.loading && !preview.error)}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onPreviewKeyDown}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-2">
        <Button variant="ghost" size="sm" className={cn("text-ui", focusRing)} onClick={back}>
          <ArrowLeft data-icon="inline-start" />
          Back to folder
        </Button>
        {preview.data ? (
          <span className="min-w-0 truncate text-muted-foreground">
            {formatBytes(preview.data.sizeBytes)}
          </span>
        ) : null}
        <span className="ml-auto" />
        {onOpenFile && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open file in new tab"
            title="Open in new tab"
            onClick={() => onOpenFile(file)}
          >
            <ExternalLink />
          </Button>
        )}
        <RefreshFileButton loading={preview.loading} reload={preview.reload} />
        <ReferenceButton onClick={() => onReference(`\`${file}\` in ${project.title}`)} />
      </div>
      {preview.error !== undefined ? (
        <LoadError message={preview.error} onRetry={preview.reload} />
      ) : preview.data ? (
        <Preview target={target} project={project} file={file} data={preview.data} />
      ) : (
        <Loading />
      )}
    </div>
  );
}

export function ProjectFilesView({
  project,
  path,
  file,
  onNavigate,
  onReference,
  target = CHECKOUT,
  onOpenFile,
}: {
  project: Project;
  path: string;
  file: string | null;
  onNavigate: (next: { path: string; file: string | null }) => void;
  onReference: (text: string) => void;
  target?: ChangeTarget;
  onOpenFile?: (path: string) => void;
}) {
  const query = workspaceQuery(project.id, target);
  // Both stay mounted here so returning to a folder shows its last listing while it refreshes.
  const listing = useLiveFileRequest<ProjectFiles>(
    file === null ? `/api/workbench/files?${query}&path=${encodeURIComponent(path)}` : null,
  );
  const preview = useLiveFileRequest<ProjectFile>(
    file !== null ? `/api/workbench/file?${query}&path=${encodeURIComponent(file)}` : null,
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col text-ui">
      <Breadcrumb path={path} file={file} onNavigate={onNavigate} />
      {file === null ? (
        <FolderPane
          project={project}
          path={path}
          listing={listing}
          onNavigate={onNavigate}
          onOpenFile={onOpenFile}
        />
      ) : (
        <FilePane
          project={project}
          path={path}
          file={file}
          preview={preview}
          target={target}
          onNavigate={onNavigate}
          onReference={onReference}
          onOpenFile={onOpenFile}
        />
      )}
    </div>
  );
}

/** A pinned file has its own tab and workspace identity; it never falls back to another checkout. */
export function FileSurfaceView({
  surface,
  project,
  onReference,
  onClose,
}: {
  surface: FileSurface;
  project: Project | undefined;
  onReference: (text: string) => void;
  onClose: () => void;
}) {
  const preview = useLiveFileRequest<ProjectFile>(
    project
      ? `/api/workbench/file?${workspaceQuery(project.id, surface.target)}&path=${encodeURIComponent(surface.path)}`
      : null,
  );
  if (!project)
    return (
      <Notice>
        This project is no longer authorized. <button onClick={onClose}>Close file</button>
      </Notice>
    );
  return (
    <section
      data-work-area-ready={Boolean(preview.data && !preview.loading && !preview.error)}
      className="flex h-full min-h-0 flex-col"
    >
      <SurfaceHeader
        icon={<File />}
        title={baseName(surface.path)}
        subtitle={surface.path}
        actions={
          <>
            <ReferenceButton
              onClick={() => onReference(`\`${surface.path}\` in ${project.title}`)}
            />
            <RefreshFileButton loading={preview.loading} reload={preview.reload} />
          </>
        }
      />
      {preview.error ? (
        <LoadError message={preview.error} onRetry={preview.reload} />
      ) : !preview.data ? (
        <Loading />
      ) : (
        <Preview
          project={project}
          target={surface.target}
          file={surface.path}
          data={preview.data}
          revealLine={surface.revealLine}
        />
      )}
    </section>
  );
}
