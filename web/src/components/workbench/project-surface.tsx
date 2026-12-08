import { useState } from "react";
import { ProjectDevLinks } from "./project-dev-links";
import { RefreshCwIcon } from "@/components/icons";

import type { Project } from "@/lib/api";
import { targetKey, type ChangeTarget, type ProjectSurface, type ProjectView } from "@/lib/workbench";
import type { CapabilityState } from "@/hooks/use-workbench-capabilities";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ProjectChangesView } from "./project-changes";
import { ProjectFilesView } from "./project-files";
import { ChangelogSurface } from "./changelog-surface";
import { ProjectPullRequestsView } from "./project-pull-requests";
import { ProjectBriefView } from "./project-brief";
import { SurfaceState } from "./surface-state";
import { WorkspacePicker } from "./workspace-target";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const views: { id: ProjectView; label: string }[] = [
  { id: "brief", label: "Brief" },
  { id: "files", label: "Files" },
  { id: "changes", label: "Changes" },
  { id: "changelog", label: "Changelog" },
  { id: "pull-requests", label: "Pull requests" },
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
      <p>Project files aren’t available from this Tot service.</p>
      <p className="text-muted-foreground">{capabilities.reason}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCwIcon data-icon="inline-start" />
        Check again
      </Button>
    </div>
  );
}

export function ProjectSurfaceView({
  surface,
  project,
  capabilities,
  onRetryCapabilities,
  onNavigate,
  onReference,
  onOpenFile,
}: {
  surface: ProjectSurface;
  project: Project | undefined;
  capabilities: CapabilityState;
  onRetryCapabilities: () => void;
  onNavigate: (
    patch: Partial<Pick<ProjectSurface, "view" | "path" | "file" | "target" | "scope">>,
  ) => void;
  onReference: (text: string) => void;
  onOpenFile: (path: string, target: ChangeTarget) => void;
}) {
  const showChangelog = surface.view === "changelog";
  const [visitedChangelog, setVisitedChangelog] = useState(false);
  if (showChangelog && !visitedChangelog) setVisitedChangelog(true);
  if (!project)
    return (
      <p className="px-4 py-4 text-ui text-muted-foreground">
        This project is unavailable in Tot. Check its folder in Settings → Projects.
      </p>
    );

  const body =
    capabilities.status !== "ready" ? (
      <Unavailable capabilities={capabilities} onRetry={onRetryCapabilities} />
    ) : surface.view === "brief" ? (
      <ProjectBriefView key={project.id} projectId={project.id} onAsk={onReference} />
    ) : surface.view === "pull-requests" ? (
      capabilities.capabilities.pullRequests ? (
        <ProjectPullRequestsView key={project.id} projectId={project.id} />
      ) : (
        <SurfaceState kind="limited">Update the Tot host to see project pull requests.</SurfaceState>
      )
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
    <section aria-label={project.title} className="@container flex h-full min-h-0 flex-col">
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
            className="h-8 shrink-0 gap-3 p-0"
          >
            {views.map((view) => (
              <TabsTrigger
                key={view.id}
                value={view.id}
                className="h-8 rounded-none border-0 px-1 group-data-horizontal/tabs:after:bottom-0 data-[state=active]:text-foreground data-[state=active]:font-medium"
              >
                {view.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <ProjectDevLinks projectId={project.id} />
          {surface.view !== "pull-requests" && surface.view !== "brief" && <div className="ml-auto flex max-w-full min-w-0 justify-end">
            <WorkspacePicker
              projectId={project.id}
              target={surface.target}
              onChange={(target) => onNavigate({ target, file: null, path: "" })}
            />
          </div>}
        </div>
        {(!showChangelog || capabilities.status !== "ready") && (
          <TabsContent value={surface.view} className="min-h-0 flex-1">
            {body}
          </TabsContent>
        )}
        {visitedChangelog && capabilities.status === "ready" && (
          <TabsContent
            value="changelog"
            forceMount
            hidden={!showChangelog}
            className="min-h-0 flex-1"
          >
            <ChangelogSurface
              key={`${project.id}:${targetKey(surface.target)}`}
              projectId={project.id}
              target={surface.target}
              project={project}
              visible={showChangelog}
            />
          </TabsContent>
        )}
      </Tabs>
    </section>
  );
}
