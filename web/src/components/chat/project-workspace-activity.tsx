import { useContext } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ProjectDevLinks } from "@/components/workbench/project-dev-links";
import { ChevronRightIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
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

export function ProjectWorkspaceDetails({
  persona,
  close,
}: {
  persona: PersonaSummary;
  close: () => void;
}) {
  const navigation = useContext(LocalNavigationContext);
  const environmentId = useDirectChat()?.environmentId;
  const teams = (persona.teams ?? []).filter((team) =>
    team.assignments.some((task) => task.status !== "withdrawn"),
  );

  return (
    <section aria-label="Assignments">
      {persona.projectId && <ProjectDevLinks projectId={persona.projectId} onOpen={close} />}
      {persona.hasWorkspacePreview && persona.projectId && navigation?.workspacePreview && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            close();
            navigation.workspacePreview!(persona.projectId!);
          }}
        >
          View workspace
        </Button>
      )}
      {teams.map((team) => (
        <div key={team.owner} className="py-1">
          {teams.length > 1 && (
            <h3 className="px-2 pb-1.5 text-ui-xs font-medium text-muted-foreground">
              {team.title}
            </h3>
          )}
          {team.assignments.map((task) => (
            <Collapsible key={task.id} className="group/assignment">
              <CollapsibleTrigger asChild>
                <Button
                  variant="ghost"
                  className="h-auto w-full justify-start whitespace-normal py-2 text-left"
                >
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
                    className="size-3.5 text-muted-foreground group-data-[state=open]/assignment:rotate-90"
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col items-start gap-1.5 px-2 pb-2 pl-9 text-ui-xs">
                {task.files.map((file) => (
                  <p key={file.path} className="break-all text-muted-foreground">
                    {file.path}
                  </p>
                ))}
                {task.threadId && navigation && environmentId ? (
                  <Button
                    variant="link"
                    size="sm"
                    type="button"
                    onClick={() => {
                      close();
                      navigation.thread(task.threadId!, environmentId);
                    }}
                  >
                    Open worker thread
                  </Button>
                ) : (
                  task.detail && <p className="break-words">{task.detail}</p>
                )}
              </CollapsibleContent>
            </Collapsible>
          ))}
        </div>
      ))}
    </section>
  );
}
