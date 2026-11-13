import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronRightIcon,
  FolderCodeIcon,
  NotebookPenIcon,
  SearchIcon,
  XIcon,
} from "@/components/icons";

import { terminalStatuses, type Agent, type Project, type Work } from "@/lib/api";
import { markProjectIconBroken, useProjectIcon } from "@/lib/project-icons";
import { isScratch } from "@/lib/scratch-project";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

// Below this many projects a filter costs more attention than it saves.
const FILTER_MIN = 8;
const liveStatuses = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export type ProjectActivity = { running: number; waiting: number };

/** Live T3 threads per project from the shared agents snapshot, plus Tot's own active workers so new delegation shows at once. */
export function useProjectActivity(agents: readonly Agent[] | undefined, work: readonly Work[]) {
  return useMemo(() => {
    const byProject = new Map<string, ProjectActivity>();
    const seen = new Set<string>();
    const add = (projectId: string | null | undefined, threadId: string, status: string) => {
      if (!projectId || seen.has(threadId) || !liveStatuses.has(status)) return;
      seen.add(threadId);
      const entry = byProject.get(projectId) ?? { running: 0, waiting: 0 };
      if (status === "waiting") entry.waiting++;
      else entry.running++;
      byProject.set(projectId, entry);
    };
    for (const agent of agents ?? []) add(agent.projectId, agent.threadId, agent.status);
    for (const w of work) {
      if (terminalStatuses.has(w.status)) continue;
      for (const worker of w.workers ?? []) add(worker.projectId, worker.threadId, worker.status);
    }
    return byProject;
  }, [agents, work]);
}

function ProjectIcon({ project }: { project: Project }) {
  const icon = useProjectIcon(project);
  if (isScratch(project))
    return <NotebookPenIcon aria-hidden className="text-sidebar-foreground/60" />;
  if (icon.status === "loading") return <span aria-hidden className="size-4 shrink-0" />;
  return icon.status === "ready" ? (
    <img
      src={icon.url}
      alt=""
      className="size-4 shrink-0 rounded-[4px] object-contain"
      onError={() => markProjectIconBroken(project)}
    />
  ) : (
    <FolderCodeIcon aria-hidden className="text-sidebar-foreground/60" />
  );
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function describeActivity(activity: ProjectActivity | undefined) {
  if (!activity) return null;
  return [
    activity.running && `${plural(activity.running, "agent")} running`,
    activity.waiting && `${activity.waiting} waiting for input`,
  ]
    .filter(Boolean)
    .join(", ");
}

function ActivityMark({
  activity,
  compact,
}: {
  activity: ProjectActivity | undefined;
  compact?: boolean;
}) {
  if (!activity) return null;
  const total = activity.running + activity.waiting;
  return (
    <span
      aria-hidden
      className="ml-auto flex shrink-0 items-center gap-1.5 overflow-visible! pl-1 text-ui-2xs font-medium text-sidebar-foreground/70 tabular-nums"
    >
      {!compact && total > 0 && <span>{total}</span>}
      <span className="relative flex size-2">
        {activity.running > 0 && !activity.waiting && (
          <span className="absolute inset-0 animate-ping rounded-full bg-sidebar-primary/50 motion-reduce:hidden" />
        )}
        <span
          className={cn(
            "relative size-2 rounded-full",
            activity.waiting ? "bg-(--tot-waiting)" : "bg-sidebar-primary",
          )}
        />
      </span>
    </span>
  );
}

function ProjectRow({
  project,
  activity,
  selected,
  compact,
  onSelect,
}: {
  project: Project;
  activity: ProjectActivity | undefined;
  selected: boolean;
  compact?: boolean;
  onSelect: (project: Project) => void;
}) {
  const status = describeActivity(activity);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-project-row
        isActive={selected}
        aria-current={selected ? "true" : undefined}
        aria-label={status ? `${project.title}, ${status}` : project.title}
        title={project.workspaceRoot}
        onClick={() => onSelect(project)}
        className="max-md:h-10 [&>span]:min-w-0"
      >
        <ProjectIcon project={project} />
        <span className="truncate">{project.title}</span>
        <ActivityMark activity={activity} compact={compact} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

type SidebarProjectsProps = {
  projects: Project[];
  activity: Map<string, ProjectActivity>;
  selectedProjectId?: string;
  onSelect: (project: Project) => void;
};

/** Authorized projects in shared recent-work order. Selection opens context only. */
export function SidebarProjects({
  projects,
  activity,
  selectedProjectId,
  onSelect,
}: SidebarProjectsProps) {
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? projects.filter(
        (p) =>
          p.title.toLowerCase().includes(needle) || p.workspaceRoot?.toLowerCase().includes(needle),
      )
    : projects;

  function onFilterKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      list.current?.querySelector<HTMLElement>("[data-project-row]")?.focus();
    }
  }

  // Up/down moves between rows; the filter sits above the first.
  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-project-row]") ?? [])];
    const index = rows.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
    else if (event.key === "ArrowUp")
      list.current?.parentElement?.querySelector<HTMLInputElement>("[data-sidebar=input]")?.focus();
  }

  if (!projects.length) return null;

  return (
    <>
      <Collapsible open={open} onOpenChange={setOpen} asChild>
        <SidebarGroup className="p-0 pt-3">
          <SidebarGroupLabel
            asChild
            className="h-7 px-2 text-xs font-medium text-sidebar-foreground/60"
          >
            <CollapsibleTrigger className="group/label w-full rounded-md transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground max-md:h-9">
              <span>Projects</span>
              <span className="ml-1.5 font-normal tabular-nums">{projects.length}</span>
              <ChevronRightIcon
                aria-hidden
                className="ml-auto transition-transform group-data-[state=open]/label:rotate-90"
              />
            </CollapsibleTrigger>
          </SidebarGroupLabel>
          <CollapsibleContent>
            <SidebarGroupContent className="flex flex-col gap-1.5 pt-1">
              {projects.length >= FILTER_MIN && (
                <div className="relative px-px">
                  <SearchIcon
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <SidebarInput
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={onFilterKey}
                    placeholder="Filter projects"
                    aria-label="Filter projects"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 rounded-lg border-sidebar-border bg-background/70 pr-8 pl-8 text-ui max-md:h-10 max-md:text-base"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setQuery("")}
                      className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring max-md:size-9"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
              <div ref={list} onKeyDown={onListKey}>
                {matches.length ? (
                  <SidebarMenu className="gap-px">
                    {matches.map((project) => (
                      <ProjectRow
                        key={project.id}
                        project={project}
                        activity={activity.get(project.id)}
                        selected={project.id === selectedProjectId}
                        compact
                        onSelect={onSelect}
                      />
                    ))}
                  </SidebarMenu>
                ) : (
                  <p role="status" className="px-2 py-3 text-ui text-muted-foreground">
                    No projects match “{query.trim()}”.
                  </p>
                )}
              </div>
            </SidebarGroupContent>
          </CollapsibleContent>
        </SidebarGroup>
      </Collapsible>
    </>
  );
}
