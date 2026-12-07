import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "@/components/icons";
import { ApiError, getJson, type Project } from "@/lib/api";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { targetKey, type ChangeTarget } from "@/lib/workbench";
import type { ProjectFile } from "@/lib/workbench-bridge";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SurfaceState } from "./surface-state";
import { workspaceQuery } from "@/lib/workbench";
import { useSurfaceActive } from "./surface-active";

type Discovery = {
  files: string[];
  truncated: boolean;
  filePath?: string;
  file?: ProjectFile;
  fileUnchanged?: boolean;
  fileRevision?: string;
};

const MAX_CHANGELOG_CACHE = 16;
const changelogFileCache = new Map<string, ProjectFile>();

function cacheKey(query: string, path: string): string {
  return `${query}\0${path}`;
}

function getCachedFile(query: string, path: string | null): ProjectFile | null {
  if (!path) return null;
  return changelogFileCache.get(cacheKey(query, path)) ?? null;
}

function putCachedFile(query: string, file: ProjectFile): void {
  const key = cacheKey(query, file.path);
  changelogFileCache.delete(key);
  if (changelogFileCache.size >= MAX_CHANGELOG_CACHE) {
    const oldest = changelogFileCache.keys().next().value;
    if (oldest !== undefined) changelogFileCache.delete(oldest);
  }
  changelogFileCache.set(key, file);
}

async function fetchConditionalFile(
  query: string,
  path: string,
  revision: string | undefined,
  signal: AbortSignal,
): Promise<{ unchanged: true } | { unchanged: false; file: ProjectFile }> {
  const response = await apiFetch(
    `/api/workbench/file?${query}&path=${encodeURIComponent(path)}`,
    {
      signal,
      headers: {
        accept: "application/json",
        ...(revision ? { "if-none-match": `"${revision}"` } : {}),
      },
    },
  );
  if (response.status === 304) return { unchanged: true };
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(data.error ?? "The request failed.", response.status);
  }
  const file = (await response.json()) as ProjectFile;
  return { unchanged: false, file };
}

/**
 * Discovers the workspace's changelog files and loads (or live-revalidates via ETag) the
 * active changelog in one round trip, eliminating the discovery -> file waterfall.
 */
function useChangelogDiscovery(
  query: string,
  preferredPath: string | null,
  enabled: boolean,
  retry: number,
) {
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [initialFile, setInitialFile] = useState<{ query: string; file: ProjectFile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const preferredRef = useRef(preferredPath);
  preferredRef.current = preferredPath;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const preferred = preferredRef.current;
    const cached = getCachedFile(query, preferred);
    const params = new URLSearchParams({ includeFile: "1" });
    if (preferred) params.set("preferredPath", preferred);
    getJson<Discovery>(`/api/workbench/changelogs?${query}&${params.toString()}`, {
      signal: controller.signal,
      headers: cached?.revision ? { "if-none-match": `"${cached.revision}"` } : undefined,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setDiscovery(result);
        if (result.fileUnchanged && cached && result.filePath === cached.path) {
          setInitialFile({ query, file: cached });
        } else if (result.file && result.file.kind === "text") {
          putCachedFile(query, result.file);
          setInitialFile({ query, file: result.file });
        }
        setError(null);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [query, enabled, retry]);

  return { discovery, initialFile, error };
}

/** Polls the chosen changelog while it is visible using conditional ETag revalidation. */
function useChangelogFile(
  query: string,
  path: string | null,
  enabled: boolean,
  retry: number,
  storageKey: string,
  seeded: { query: string; file: ProjectFile } | null,
) {
  const [loaded, setLoaded] = useState<{ query: string; file: ProjectFile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seededFile = seeded?.query === query && seeded.file.path === path ? seeded.file : null;
  const loadedFile = loaded?.query === query && loaded.file.path === path ? loaded.file : null;
  const currentFile =
    loadedFile && (!seededFile || loadedFile.revision !== seededFile.revision)
      ? loadedFile
      : seededFile;
  const seededRef = useRef(seededFile);
  seededRef.current = seededFile;

  useEffect(() => {
    if (!path || !enabled) return;
    localStorage.setItem(storageKey, path);
    let stopped = false,
      busy = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (document.hidden || busy || stopped) return;
      busy = true;
      controller = new AbortController();
      try {
        const cached = getCachedFile(query, path);
        const result = await fetchConditionalFile(query, path, cached?.revision, controller.signal);
        if (!stopped) {
          if (result.unchanged) {
            if (cached) {
              setLoaded((previous) =>
                previous?.query === query &&
                previous.file.revision === cached.revision &&
                previous.file.path === cached.path
                  ? previous
                  : { query, file: cached },
              );
            }
          } else {
            const next = result.file;
            if (next.kind !== "text") throw new Error("This changelog is no longer a text file.");
            putCachedFile(query, next);
            setLoaded((previous) =>
              previous?.query === query &&
              previous.file.revision === next.revision &&
              previous.file.path === next.path
                ? previous
                : { query, file: next },
            );
          }
          setError(null);
        }
      } catch (e) {
        if (!stopped)
          setError(
            e instanceof Error
              ? `${e.message} The selected changelog may have moved or been removed.`
              : "Changelog unavailable.",
          );
      } finally {
        busy = false;
      }
    };
    // Skip redundant immediate fetch when discovery already loaded or revalidated this exact file.
    if (!seededRef.current) void refresh();
    const timer = setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      controller?.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [query, path, enabled, retry, storageKey, seededFile]);
  return { file: currentFile, error };
}

function ChangelogPicker({
  discovery,
  path,
  onChoose,
}: {
  discovery: Discovery | null;
  path: string | null;
  onChoose: (path: string) => void;
}) {
  if (discovery && discovery.files.length > 1)
    return (
      <Select value={path ?? undefined} onValueChange={onChoose}>
        <SelectTrigger size="sm" aria-label="Changelog file" className="w-full min-w-0 flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {discovery.files.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  return (
    <p
      className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground"
      title={path ?? undefined}
    >
      {path}
    </p>
  );
}

function ChangelogBody({
  error,
  discovery,
  path,
  file,
  onRetry,
}: {
  error: string | null;
  discovery: Discovery | null;
  path: string | null;
  file: ProjectFile | null;
  onRetry: () => void;
}) {
  if (error) return <SurfaceState kind="error" message={error} onRetry={onRetry} />;
  if (!discovery) return <SurfaceState kind="loading" />;
  if (!path)
    return (
      <SurfaceState
        kind="empty"
        title="No changelog found"
        description="No conventional changelog Markdown file was found in this workspace's bounded search. No files were created."
      />
    );
  if (!file) return <SurfaceState kind="loading" />;
  return (
    <>
      <Markdown text={file.text ?? ""} />
      {file.truncated && (
        <p className="mt-4 text-xs text-muted-foreground">
          This file exceeds the preview limit. Only the beginning is shown.
        </p>
      )}
    </>
  );
}

/** A project's changelog, shown as one view of its project tab in the tab's workspace. */
export function ChangelogSurface({
  projectId,
  target,
  project,
}: {
  projectId: string;
  target: ChangeTarget;
  project?: Project;
}) {
  const active = useSurfaceActive();
  const key = machineStorageKey(`tot:changelog:${projectId}:${targetKey(target)}`);
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(key));
  const [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const query = workspaceQuery(projectId, target);
  const enabled = active && Boolean(project);
  const { discovery, initialFile, error: discoveryError } = useChangelogDiscovery(
    query,
    chosen,
    enabled,
    retry,
  );
  // The chosen file while discovery still lists it, otherwise the first one found.
  const path =
    discovery && !(chosen && discovery.files.includes(chosen))
      ? (discovery.files[0] ?? null)
      : chosen;
  const { file, error: fileError } = useChangelogFile(
    query,
    path,
    enabled && Boolean(discovery),
    retry,
    key,
    initialFile,
  );
  const error = discoveryError ?? fileError;
  const choose = (next: string) => {
    setChosen(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  const again = () => setRetry((n) => n + 1);
  if (!project)
    return (
      <SurfaceState
        kind="error"
        message="This project is unavailable. Check the project in Tot Settings."
      />
    );
  return (
    <section
      data-work-area-ready={Boolean(discovery && !error && (!path || file))}
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-1.5">
        <ChangelogPicker discovery={discovery} path={path} onChoose={choose} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh changelog and discover files"
          onClick={again}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto p-4 [overflow-anchor:auto]">
        <ChangelogBody
          error={error}
          discovery={discovery}
          path={path}
          file={file}
          onRetry={again}
        />
        {discovery?.truncated && (
          <p className="mt-4 text-xs text-muted-foreground">
            Discovery reached its directory or file limit. This is a partial list.
          </p>
        )}
      </div>
    </section>
  );
}
