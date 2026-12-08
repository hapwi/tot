import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "@/components/icons";
import { getJson, type Project } from "@/lib/api";
import { machineStorageKey } from "@/lib/machines";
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

type Discovery = { files: string[]; truncated: boolean; file?: ProjectFile };

/** A successful bundled response can seed the exact selection's first poll. */
function useChangelog(query: string, storageKey: string, enabled: boolean, retry: number) {
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(storageKey));
  const [discovery, setDiscovery] = useState<{ query: string; result: Discovery } | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ query: string; file: ProjectFile } | null>(null);
  const [confirmed, setConfirmed] = useState<{ source: Discovery; path: string } | null>(null);
  const current = discovery?.query === query ? discovery.result : null;
  const path = current?.files.includes(chosen ?? "") ? chosen : (current?.files[0] ?? null);
  const bundled = useRef<Discovery | null>(null);
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;

  useEffect(() => {
    if (!enabled) {
      setDiscovery(null);
      setDiscoveryError(null);
      setFileError(null);
      setConfirmed(null);
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({ includeFile: "1" });
    if (chosenRef.current) params.set("preferredPath", chosenRef.current);
    getJson<Discovery>(`/api/workbench/changelogs?${query}&${params}`, {
      signal: controller.signal,
    }).then(
      (result) => {
        if (controller.signal.aborted) return;
        bundled.current = result;
        setDiscovery({ query, result });
        setDiscoveryError(null);
      },
      (error) => {
        if (!controller.signal.aborted) setDiscoveryError(error.message);
      },
    );
    return () => controller.abort();
  }, [query, enabled, retry]);

  useEffect(() => {
    if (!enabled || !current || !path) return;
    const controller = new AbortController();
    let busy = false;
    localStorage.setItem(storageKey, path);
    const accept = (next: ProjectFile) => {
      if (next.kind !== "text") throw new Error("This changelog is no longer a text file.");
      setLoaded((previous) =>
        previous?.query === query &&
        previous.file.path === path &&
        previous.file.text === next.text &&
        previous.file.truncated === next.truncated
          ? previous
          : { query, file: next },
      );
      setConfirmed((previous) =>
        previous?.source === current && previous.path === path
          ? previous
          : { source: current, path },
      );
      setFileError(null);
    };
    const refresh = async (seed?: ProjectFile) => {
      if (document.hidden || busy || controller.signal.aborted) return;
      busy = true;
      try {
        const next =
          seed ??
          (await getJson<ProjectFile>(
            `/api/workbench/file?${query}&path=${encodeURIComponent(path)}`,
            { signal: controller.signal },
          ));
        if (!controller.signal.aborted) accept(next);
      } catch (error) {
        if (!controller.signal.aborted)
          setFileError(
            error instanceof Error
              ? `${error.message} The selected changelog may have moved or been removed.`
              : "Changelog unavailable.",
          );
      } finally {
        busy = false;
      }
    };
    const seed =
      bundled.current === current && current.file?.path === path ? current.file : undefined;
    bundled.current = null;
    const poll = () => void refresh();
    void refresh(seed);
    const timer = setInterval(poll, 5000);
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [query, path, enabled, storageKey, current]);

  return {
    discovery: current,
    path,
    setChosen,
    loaded,
    ready: confirmed?.source === current && confirmed?.path === path,
    error: discoveryError ?? fileError,
  };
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
  return null;
}

/** A project's changelog, shown as one view of its project tab in the tab's workspace. */
export function ChangelogSurface({
  projectId,
  target,
  project,
  visible,
}: {
  projectId: string;
  target: ChangeTarget;
  project?: Project;
  visible: boolean;
}) {
  const active = useSurfaceActive();
  const key = machineStorageKey(`tot:changelog:${projectId}:${targetKey(target)}`);
  const [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const query = workspaceQuery(projectId, target);
  const { discovery, path, setChosen, loaded, ready, error } = useChangelog(
    query,
    key,
    active && visible && Boolean(project),
    retry,
  );
  const file =
    !error && ready && loaded?.query === query && loaded.file.path === path ? loaded.file : null;
  useEffect(() => {
    if (visible && scroll.current) scroll.current.scrollTop = 0;
  }, [visible]);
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
        {loaded?.query === query && (
          <div hidden={!file}>
            <Markdown text={loaded.file.text ?? ""} />
            {loaded.file.truncated && (
              <p className="mt-4 text-xs text-muted-foreground">
                This file exceeds the preview limit. Only the beginning is shown.
              </p>
            )}
          </div>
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
