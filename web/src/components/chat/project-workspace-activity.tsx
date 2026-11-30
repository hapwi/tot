import { useContext } from "react";
import { ChevronRightIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { WorkspacePreviewSummary } from "@/components/workbench/workspace-preview";
import type { PersonaSummary } from "@/lib/act-as";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { providerLabel } from "@/lib/provider-label";
import { useDirectChat } from "./chat-context";

const teamStatus: Record<string, string> = {
  assigned: "Assigned",
  editing: "In progress",
  ready: "Ready for review",
  applying: "Integrating",
  integrated: "Integrated",
  withdrawn: "Withdrawn",
};

/** Whether a project persona has workspace state worth showing in its activity card. */
export const hasWorkspaceActivity = (persona: PersonaSummary) =>
  Boolean(persona.teams?.length || (persona.hasWorkspacePreview && persona.projectId));

/**
 * The label of a project's card while its bot is idle but its workspace has state: the most
 * pressing assignment state first, then a plain workspace label for a reviewed preview.
 */
export function workspaceCardLabel(persona: PersonaSummary) {
  const assignments = persona.teams?.flatMap((team) => team.assignments) ?? [];
  const count = (status: string) => assignments.filter((task) => task.status === status).length;
  const ready = count("ready");
  if (ready)
    return ready === 1 ? "1 assignment ready for review" : `${ready} assignments ready for review`;
  if (count("applying")) return `${persona.name} is integrating`;
  const open = count("assigned") + count("editing");
  if (open) return open === 1 ? "1 assignment in progress" : `${open} assignments in progress`;
  if (persona.teams?.some((team) => !team.assignments.length)) return "Waiting for assignments";
  if (assignments.length) return "Work integrated";
  return `${persona.name} workspace`;
}

/**
 * Live workspace state for one project: the default Foundry preview with its running app and
 * terminals, then each team's assignments. Rendered inside the project's normal activity card,
 * whether the project bot is working or idle.
 */
export function ProjectWorkspaceDetails({
  persona,
  close,
}: {
  persona: PersonaSummary;
  close: () => void;
}) {
  const navigation = useContext(LocalNavigationContext);
  const environmentId = useDirectChat()?.environmentId;
  const teams = persona.teams ?? [];
  const projectId = persona.projectId;
  return (
    <section aria-label={persona.name + " workspace"} className="flex flex-col">
      {persona.hasWorkspacePreview && projectId && (
        <WorkspacePreviewSummary
          projectId={projectId}
          onOpenPreview={
            navigation?.workspacePreview
              ? () => {
                  close();
                  navigation.workspacePreview!(projectId);
                }
              : undefined
          }
        />
      )}
      {teams.map((team) => (
        <div key={team.owner} className="py-1">
          {(teams.length > 1 || persona.hasWorkspacePreview) && (
            <h3 className="px-2 pb-1.5 text-ui-xs font-medium text-muted-foreground">
              {team.title}
            </h3>
          )}
          {!team.assignments.length && (
            <p className="px-2 text-ui-xs text-muted-foreground">Waiting for assignments</p>
          )}
          {team.assignments.map((task) => (
            <details key={task.id} className="group/assignment">
              <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-md px-2 py-2 hover:bg-foreground/5 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ProviderIcon driverKind={task.provider} className="size-5" />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-ui font-medium leading-snug">
                    {task.title}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-ui-xs text-muted-foreground">
                    {task.provider && <span>{providerLabel(task.provider)} ·</span>}
                    <span>{teamStatus[task.status] ?? task.status}</span>
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-3.5 text-muted-foreground group-open/assignment:rotate-90"
                />
              </summary>
              <div className="space-y-1.5 px-2 pb-2 pl-9 text-ui-xs">
                {task.files.map((file) => (
                  <p key={file.path} className="break-all text-muted-foreground">
                    {file.path}
                  </p>
                ))}
                {task.threadId && navigation && environmentId ? (
                  <button
                    type="button"
                    className="text-foreground underline decoration-border underline-offset-4 hover:decoration-current"
                    onClick={() => {
                      close();
                      navigation.thread(task.threadId!, environmentId);
                    }}
                  >
                    Open worker thread
                  </button>
                ) : (
                  task.detail && <p className="break-words">{task.detail}</p>
                )}
              </div>
            </details>
          ))}
        </div>
      ))}
    </section>
  );
}
