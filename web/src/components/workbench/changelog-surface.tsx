import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { getJson, type Project } from "@/lib/api";
import { machineStorageKey } from "@/lib/machines";
import { targetKey, type Surface } from "@/lib/workbench";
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
import { SurfaceHeader } from "./surface-header";
import { SurfaceState } from "./surface-state";
import { workspaceQuery } from "@/lib/workbench";
import { useSurfaceActive } from "./surface-active";

type Changelog = Extract<Surface, { kind: "changelog" }>;
type Discovery = { files: string[]; truncated: boolean };

/** Finds the workspace's changelog files. */
function useChangelogDiscovery(query: string, enabled: boolean, retry: number) {
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    getJson<Discovery>(`/api/workbench/changelogs?${query}`, { signal: controller.signal })
      .then((result) => {
        setDiscovery(result);
        setError(null);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [query, enabled, retry]);
  return { discovery, error };
}

/** Polls the chosen changelog while it is visible. A file from another path or workspace is never shown. */
function useChangelogFile(
  query: string,
  path: string | null,
  enabled: boolean,
  retry: number,
  storageKey: string,
) {
  const [loaded, setLoaded] = useState<{ query: string; file: ProjectFile } | null>(null);
  const [error, setError] = useState<string | null>(null);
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
        const next = await getJson<ProjectFile>(
          `/api/workbench/file?${query}&path=${encodeURIComponent(path)}`,
          { signal: controller.signal },
        );
        if (!stopped) {
          if (next.kind !== "text") throw new Error("This changelog is no longer a text file.");
          setLoaded((previous) =>
            previous?.query === query &&
            previous.file.revision === next.revision &&
            previous.file.path === next.path
              ? previous
              : { query, file: next },
          );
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
    void refresh();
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
  }, [query, path, enabled, retry, storageKey]);
  return { file: loaded?.query === query && loaded.file.path === path ? loaded.file : null, error };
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
      <div className="px-3 py-2">
        <Select value={path ?? undefined} onValueChange={onChoose}>
          <SelectTrigger size="sm" aria-label="Changelog file" className="w-full min-w-0">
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
      </div>
    );
  return path ? (
    <p className="truncate px-4 py-2 text-xs text-muted-foreground" title={path}>
      {path}
    </p>
  ) : null;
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

export function ChangelogSurface({ surface, project }: { surface: Changelog; project?: Project }) {
  const active = useSurfaceActive();
  const key = machineStorageKey(`tot:changelog:${surface.projectId}:${targetKey(surface.target)}`);
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(key));
  const [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const query = workspaceQuery(surface.projectId, surface.target);
  const enabled = active && Boolean(project);
  const { discovery, error: discoveryError } = useChangelogDiscovery(query, enabled, retry);
  // The chosen file while discovery still lists it, otherwise the first one found.
  const path =
    discovery && !(chosen && discovery.files.includes(chosen))
      ? (discovery.files[0] ?? null)
      : chosen;
  const { file, error: fileError } = useChangelogFile(query, path, enabled, retry, key);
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
        message="This project is no longer authorized. Close this tab or reconnect T3."
      />
    );
  return (
    <section
      data-work-area-ready={Boolean(discovery && !error && (!path || file))}
      className="flex h-full min-h-0 flex-col"
    >
      <SurfaceHeader
        title={`${project.title ?? "Project"} changelog`}
        subtitle={
          surface.target.kind === "checkout"
            ? "Project checkout"
            : `Worker ${surface.target.threadId}`
        }
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh changelog and discover files"
            onClick={again}
          >
            <RefreshCwIcon />
          </Button>
        }
      />
      <ChangelogPicker discovery={discovery} path={path} onChoose={choose} />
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
