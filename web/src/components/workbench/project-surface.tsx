import { RefreshCwIcon } from "lucide-react";

import { relativeTime, type Project } from "@/lib/api";
import { useKnowledge, useAssignments } from "@/state/selectors";
import type { ChangeTarget, ProjectSurface, ProjectView } from "@/lib/workbench";
import type { CapabilityState } from "@/hooks/use-workbench-capabilities";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ProjectChangesView } from "./project-changes";
import { ProjectFilesView } from "./project-files";
import { WorkspacePicker } from "./workspace-target";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const views: { id: ProjectView; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "changes", label: "Changes" },
  { id: "notes", label: "Notes" },
];

function Unavailable({
  capabilities,
  onRetry,
}: {
  capabilities: Exclude<CapabilityState, { status: "ready" }>;
  onRetry: () => void;
}) {
  if (capabilities.status === "loading")
    return (
      <p className="flex items-center gap-2 px-4 py-4 text-ui text-muted-foreground">
        <Spinner className="size-3.5" />
        Checking what this Tot service can show…
      </p>
    );
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-4 text-ui">
      <p>Files and changes aren’t available from this Tot service.</p>
      <p className="text-muted-foreground">{capabilities.reason}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCwIcon data-icon="inline-start" />
        Check again
      </Button>
    </div>
  );
}

/** Project-scoped notes: what Tot has recorded and the assignments that touched this project. */
function ProjectNotes({
  project,
  name,
  onOpenWork,
}: {
  project: Project;
  name: string;
  onOpenWork: (workId: string) => void;
}) {
  const knowledge = useKnowledge().find((item) => item.project_id === project.id);
  const work = useAssignments().filter((item) => item.project_id === project.id);
  return (
    <div className="flex h-full min-h-0 flex-col gap-6 overflow-y-auto px-4 py-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-ui font-semibold">What {name} knows</h3>
        {knowledge ? (
          <>
            <Markdown text={knowledge.text} className="text-ui" />
            <p className="text-xs text-muted-foreground">
              Updated {relativeTime(knowledge.updated_at)}
            </p>
          </>
        ) : (
          <p className="text-ui text-muted-foreground">
            Nothing recorded for this project yet. {name} saves what it learns while working here.
          </p>
        )}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="text-ui font-semibold">Assignments</h3>
        {work.length ? (
          <ul className="-mx-2 flex flex-col">
            {work.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpenWork(item.id)}
                  className="flex w-full items-baseline gap-3 rounded-lg px-2 py-1.5 text-left text-ui outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                >
                  <span className="min-w-0 flex-1 truncate">{item.request}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {item.status.replaceAll("_", " ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ui text-muted-foreground">
            No assignments here yet. Mention {project.title} in the conversation to put {name} on
            it.
          </p>
        )}
      </section>
    </div>
  );
}

export function ProjectSurfaceView({
  surface,
  project,
  name,
  capabilities,
  onRetryCapabilities,
  onNavigate,
  onReference,
  onOpenWork,
  onOpenFile,
}: {
  surface: ProjectSurface;
  project: Project | undefined;
  name: string;
  capabilities: CapabilityState;
  onRetryCapabilities: () => void;
  onNavigate: (
    patch: Partial<Pick<ProjectSurface, "view" | "path" | "file" | "target" | "scope">>,
  ) => void;
  onReference: (text: string) => void;
  onOpenWork: (workId: string) => void;
  onOpenFile: (path: string, target: ChangeTarget) => void;
}) {
  if (!project)
    return (
      <p className="px-4 py-4 text-ui text-muted-foreground">
        This project is no longer authorized in T3. Close this tab, or reconnect T3 in Settings.
      </p>
    );

  const body =
    surface.view === "notes" ? (
      <ProjectNotes project={project} name={name} onOpenWork={onOpenWork} />
    ) : capabilities.status !== "ready" ? (
      <Unavailable capabilities={capabilities} onRetry={onRetryCapabilities} />
    ) : surface.view === "files" ? (
      <ProjectFilesView
        target={surface.target}
        onOpenFile={(path) => onOpenFile(path, surface.target)}
        project={project}
        path={surface.path}
        file={surface.file}
        onNavigate={(next) => onNavigate(next)}
        onReference={onReference}
      />
    ) : (
      <ProjectChangesView
        target={surface.target}
        scope={surface.scope}
        onScope={(scope) => onNavigate({ scope, file: null })}
        project={project}
        file={surface.file}
        onSelect={(file) => onNavigate({ file })}
        onOpenFile={(path) =>
          onNavigate({ view: "files", path: path.split("/").slice(0, -1).join("/"), file: path })
        }
        onReference={onReference}
      />
    );

  return (
    <section aria-label={project.title} className="flex h-full min-h-0 flex-col">
      <Tabs
        value={surface.view}
        onValueChange={(view) => {
          if (views.some((item) => item.id === view))
            onNavigate({ view: view as ProjectView, file: null });
        }}
        className="h-full min-h-0 flex-col gap-0"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1">
          <TabsList
            variant="line"
            aria-label={`${project.title} views`}
            className="h-9 shrink-0 gap-3"
          >
            {views.map((view) => (
              <TabsTrigger
                key={view.id}
                value={view.id}
                className="h-9 rounded-none border-0 border-b-2 border-transparent px-1 data-[state=active]:border-foreground data-[state=active]:text-foreground data-[state=active]:font-semibold"
              >
                {view.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {surface.view !== "notes" && (
            <div className="ml-auto min-w-0 max-w-[48%] flex-1">
              <WorkspacePicker
                compact
                projectId={project.id}
                target={surface.target}
                onChange={(target) => onNavigate({ target, file: null, path: "" })}
              />
            </div>
          )}
        </div>
        <TabsContent value={surface.view} className="min-h-0 flex-1">
          {body}
        </TabsContent>
      </Tabs>
    </section>
  );
}
