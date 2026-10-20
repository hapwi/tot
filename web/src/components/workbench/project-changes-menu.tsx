import { useEffect, useState } from "react";
import { FileDiffIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkbenchJson } from "./code-view";

type Inventory = {
  items: {
    projectId: string;
    title: string;
    additions: number;
    deletions: number;
    truncated: boolean;
  }[];
  unavailable: { title: string; error: string }[];
  nonGit?: { projectId: string; title: string }[];
  truncated: boolean;
};
export function ProjectChangesMenu({ onOpen }: { onOpen: (projectId: string) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("tot-conversation-interaction", close);
    return () => window.removeEventListener("tot-conversation-interaction", close);
  }, [open]);
  const { data, error, loading, reload } = useWorkbenchJson<Inventory>(
    open ? "/api/workbench/changed-projects" : null,
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="floating" size="floating" aria-label="Project changes">
          <FileDiffIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <div className="flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
          Project changes
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Refresh project changes"
            disabled={loading}
            onClick={reload}
          >
            <RefreshCwIcon />
          </Button>
        </div>
        {error ? (
          <p role="alert" className="px-1 text-xs text-destructive">
            {error}
          </p>
        ) : !data ? (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            Checking projects…
          </p>
        ) : (
          <>
            <div className="max-h-80 overflow-y-auto">
              {data.items.map((project) => (
                <button
                  type="button"
                  key={project.projectId}
                  onClick={() => {
                    onOpen(project.projectId);
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-ring"
                >
                  <span className="min-w-0 flex-1 truncate">{project.title}</span>
                  <span className="shrink-0 font-mono text-xs tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{project.additions.toLocaleString()}
                    </span>{" "}
                    <span className="text-destructive">−{project.deletions.toLocaleString()}</span>
                    {project.truncated ? "…" : ""}
                  </span>
                </button>
              ))}
            </div>
            {!data.items.length && (
              <p className="px-1 text-xs text-muted-foreground">
                No projects with added or removed lines.
              </p>
            )}
            {data.unavailable.length > 0 && (
              <details className="px-1 text-xs text-muted-foreground">
                <summary>{data.unavailable.length} projects unavailable</summary>
                {data.unavailable.map((project) => (
                  <p key={project.title}>
                    {project.title}: {project.error}
                  </p>
                ))}
              </details>
            )}
            {Boolean(data.nonGit?.length) && (
              <p className="px-1 text-xs text-muted-foreground">
                No Git repository: {data.nonGit?.map((project) => project.title).join(", ")}.
              </p>
            )}
            {data.truncated && (
              <p className="px-1 text-xs text-muted-foreground">Showing the first 100 projects.</p>
            )}
            <p className="px-1 text-xs text-muted-foreground">
              Uncommitted changes in project checkouts.
            </p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
