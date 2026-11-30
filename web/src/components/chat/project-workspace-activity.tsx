import { useContext } from "react";
import { PersonaIcon } from "@/components/act-as";
import { ChevronRightIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { usePreferences } from "@/components/preferences";
import { usePersonas } from "@/lib/act-as";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { providerLabel } from "@/lib/provider-label";
import { useDirectChat } from "./chat-context";
import { WorkingCard } from "./working-indicator";

const teamStatus: Record<string, string> = {
  assigned: "Assigned",
  editing: "In progress",
  ready: "Ready for review",
  applying: "Integrating",
  integrated: "Integrated",
  withdrawn: "Withdrawn",
};

/** A pending local review stays reachable even after all provider runs have finished. */
export function ProjectWorkspaceActivity() {
  const personas = usePersonas();
  const navigation = useContext(LocalNavigationContext);
  const environmentId = useDirectChat()?.environmentId;
  const { animate } = usePreferences();
  return personas.map((persona) => {
    const teams = persona.teams;
    if (!teams?.length) return null;
    return (
      <WorkingCard
        key={persona.id}
        visible
        name={persona.name + " workspace"}
        label={teams.length === 1 ? teams[0]!.title : persona.name + " workspaces"}
        avatar={<PersonaIcon persona={persona} className="size-4 shrink-0 rounded-sm" />}
        animate={animate}
        attention={false}
        mood="idle"
      >
        {(close) => (
          <section aria-label="Assignments">
            {persona.hasWorkspacePreview && persona.projectId && navigation?.workspacePreview && <button type="button" className="px-2 py-1.5 text-ui font-medium underline decoration-border underline-offset-4" onClick={()=>{close();navigation.workspacePreview!(persona.projectId!);}}>Open workspace preview</button>}
            {teams.map((team) => (
              <div key={team.owner} className="py-1">
                {teams.length > 1 && (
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
        )}
      </WorkingCard>
    );
  });
}
