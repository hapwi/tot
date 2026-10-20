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
import { workspaceQuery } from "./workspace-target";
import { useSurfaceActive } from "./surface-active";

type Changelog = Extract<Surface, { kind: "changelog" }>;
export function ChangelogSurface({ surface, project }: { surface: Changelog; project?: Project }) {
  const active = useSurfaceActive();
  const key = machineStorageKey(`tot:changelog:${surface.projectId}:${targetKey(surface.target)}`);
  const [path, setPath] = useState<string | null>(() => localStorage.getItem(key));
  const [discovery, setDiscovery] = useState<{ files: string[]; truncated: boolean } | null>(null);
  const [file, setFile] = useState<ProjectFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const query = workspaceQuery(surface.projectId, surface.target);
  useEffect(() => {
    if (!active || !project) return;
    const controller = new AbortController();
    getJson<{ files: string[]; truncated: boolean }>(`/api/workbench/changelogs?${query}`, {
      signal: controller.signal,
    })
      .then((result) => {
        setDiscovery(result);
        setError(null);
        setPath((previous) =>
          previous && result.files.includes(previous) ? previous : (result.files[0] ?? null),
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [query, active, project?.id, retry]);
  useEffect(() => {
    if (!path || !active || !project) return;
    localStorage.setItem(key, path);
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
          setFile((previous) =>
            previous?.revision === next.revision && previous?.path === next.path ? previous : next,
          );
          setError(null);
        }
      } catch (e) {
        if (!stopped && !controller.signal.aborted)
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
  }, [query, path, active, project?.id, retry, key]);
  useEffect(() => {
    setFile(null);
  }, [query, path]);
  const choose = (next: string) => {
    setPath(next);
    setFile(null);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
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
        title={`${project?.title ?? "Project"} changelog`}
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
            onClick={() => setRetry((n) => n + 1)}
          >
            <RefreshCwIcon />
          </Button>
        }
      />
      {discovery && discovery.files.length > 1 ? (
        <div className="px-3 py-2">
          <Select value={path ?? undefined} onValueChange={choose}>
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
      ) : (
        path && (
          <p className="truncate px-4 py-2 text-xs text-muted-foreground" title={path}>
            {path}
          </p>
        )
      )}
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto p-4 [overflow-anchor:auto]">
        {error ? (
          <SurfaceState kind="error" message={error} onRetry={() => setRetry((n) => n + 1)} />
        ) : !discovery ? (
          <SurfaceState kind="loading" />
        ) : !path ? (
          <SurfaceState
            kind="empty"
            title="No changelog found"
            description="No conventional changelog Markdown file was found in this workspace's bounded search. No files were created."
          />
        ) : !file ? (
          <SurfaceState kind="loading" />
        ) : (
          <>
            <Markdown text={file.text ?? ""} />
            {file.truncated && (
              <p className="mt-4 text-xs text-muted-foreground">
                This file exceeds the preview limit. Only the beginning is shown.
              </p>
            )}
          </>
        )}
        {discovery?.truncated && (
          <p className="mt-4 text-xs text-muted-foreground">
            Discovery reached its directory or file limit. This is a partial list.
          </p>
        )}
      </div>
    </section>
  );
}
