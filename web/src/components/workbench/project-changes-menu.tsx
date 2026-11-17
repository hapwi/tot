import { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronRightIcon, PlusMinusIcon, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { machineEpoch, subscribeMachines } from "@/lib/machines";
import {
  emptyProjectChangesState,
  PROJECT_CHANGES_STALE_MS,
  projectChangesScope,
  projectChangesState,
  refreshProjectChanges,
  subscribeProjectChanges,
} from "@/lib/project-changes";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { isScratch } from "@/lib/scratch-project";

/** Warm the inventory once the app has settled so the first open already has data. */
const WARM_DELAY_MS = 1_500;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function ProjectChangesMenu({ onOpen }: { onOpen: (projectId: string) => void }) {
  const [open, setOpen] = useState(false);
  useSyncExternalStore(subscribeMachines, machineEpoch);
  const environmentId = useStoreSelector((state) => state.meta?.connection?.environmentId);
  const scope = projectChangesScope(environmentId ?? "");
  const cached = useSyncExternalStore(subscribeProjectChanges, projectChangesState);
  const { data, error, fetching } =
    cached.scope === scope ? cached : emptyProjectChangesState(scope);
  const ready = Boolean(environmentId);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(
      () => void refreshProjectChanges(scope, { staleAfter: PROJECT_CHANGES_STALE_MS }),
      WARM_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [ready, scope]);
  useEffect(() => {
    if (open && ready)
      void refreshProjectChanges(scope, {
        staleAfter: PROJECT_CHANGES_STALE_MS,
      });
  }, [open, ready, scope]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("tot-conversation-interaction", close);
    return () => window.removeEventListener("tot-conversation-interaction", close);
  }, [open]);

  const projects = useDiscoveryProjects();
  // "No project" scratch folders are not repositories the user tracks; skipping them is expected.
  const scratch = new Set(projects.filter(isScratch).map((project) => project.id));
  const refresh = () => void refreshProjectChanges(scope);
  const notShown = deriveProjectChangesMenuNotShown(data, scratch);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="floating" size="floating" aria-label="Project changes">
              <PlusMinusIcon />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Project changes</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        aria-busy={fetching}
        className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      >
        <div className="flex h-10 items-center gap-1.5 border-b border-border pr-1.5 pl-3">
          <span className="text-sm font-medium">Project changes</span>
          {data && data.items.length > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">{data.items.length}</span>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground hover:text-foreground"
            aria-label="Refresh project changes"
            disabled={fetching}
            onClick={refresh}
          >
            <RefreshCwIcon
              className={fetching ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"}
            />
          </Button>
        </div>
        {!data && error && !fetching ? (
          <div role="alert" className="flex flex-col items-start gap-2 px-3 py-3">
            <p className="text-ui-xs text-destructive">{error}</p>
            <Button variant="outline" size="xs" onClick={refresh}>
              Try again
            </Button>
          </div>
        ) : !data ? (
          <div role="status" className="flex flex-col gap-px p-1" aria-label="Checking projects">
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                className="h-9 animate-pulse rounded-md bg-foreground/8 motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : (
          <>
            {data.items.length > 0 ? (
              <div className="grid max-h-80 grid-cols-[minmax(0,1fr)_auto_auto] gap-y-px overflow-y-auto p-1">
                {data.items.map((project) => (
                  <button
                    type="button"
                    key={project.projectId}
                    onClick={() => {
                      onOpen(project.projectId);
                      setOpen(false);
                    }}
                    className="focus-ring-inset col-span-3 grid h-9 grid-cols-subgrid items-center gap-x-2.5 rounded-md px-2 text-left text-ui transition-colors hover:bg-accent"
                  >
                    <span className="truncate">{project.title}</span>
                    <span className="text-right font-mono text-ui-xs tabular-nums text-(--tot-settled)">
                      +{project.additions.toLocaleString()}
                    </span>
                    <span
                      className="text-right font-mono text-ui-xs tabular-nums text-destructive"
                      title={project.truncated ? "Large change; counts may be partial" : undefined}
                    >
                      −{project.deletions.toLocaleString()}
                      {project.truncated ? "…" : ""}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="px-3 py-6 text-center text-ui-xs text-muted-foreground">
                No uncommitted line changes.
              </p>
            )}
            {notShown.length > 0 && (
              <Collapsible className="border-t border-border p-1">
                <CollapsibleTrigger className="focus-ring-inset group/skipped flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-left text-ui-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                  <ChevronRightIcon className="size-3.5 shrink-0 transition-transform duration-150 group-data-[state=open]/skipped:rotate-90 motion-reduce:transition-none" />
                  <span className="flex-1">Not included</span>
                  <span className="tabular-nums">{notShown.length}</span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul
                    aria-label={`${plural(notShown.length, "project")} not included`}
                    className="flex max-h-48 flex-col overflow-y-auto pb-1"
                  >
                    {notShown.map((project) => (
                      <li
                        key={project.key}
                        className="flex min-w-0 items-baseline gap-2 py-1 pr-2 pl-7 text-ui-xs"
                      >
                        <span className="min-w-0 flex-1 truncate" title={project.title}>
                          {project.title}
                        </span>
                        <span
                          className="max-w-[55%] shrink-0 truncate text-right text-muted-foreground"
                          title={project.error}
                        >
                          {project.error}
                        </span>
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}
            {error && !fetching && (
              <div
                role="alert"
                className="flex items-center gap-2 border-t border-border py-1 pr-1.5 pl-3 text-ui-2xs text-destructive"
              >
                <span className="min-w-0 flex-1">Couldn’t refresh. Showing the last result.</span>
                <Button variant="ghost" size="xs" onClick={refresh}>
                  Retry
                </Button>
              </div>
            )}
            {data.truncated && (
              <p className="border-t border-border px-3 py-2 text-ui-2xs text-muted-foreground">
                Showing the first 100 projects
              </p>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function deriveProjectChangesMenuNotShown(
  data: import("@/lib/project-changes").ProjectChanges | undefined,
  scratch: Set<string>,
): { title: string; error: string; key: string }[] {
  return data
    ? [
        ...data.unavailable
          .filter((project) => !scratch.has(project.projectId ?? ""))
          .map((project) => ({
            ...project,
            key: `u:${project.title}`,
          })),
        ...(data.nonGit ?? [])
          .filter((project) => !scratch.has(project.projectId))
          .map((project) => ({
            title: project.title,
            error: "No Git repository",
            key: `g:${project.projectId}`,
          })),
      ]
    : [];
}
