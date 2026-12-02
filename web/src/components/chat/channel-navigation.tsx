import { useContext } from "react";
import { Button as Row } from "@ui-sdk/react/button";
import { ProjectFavicon } from "@/components/agent-task";
import { Companion } from "@/components/companion";
import { PanelLeftClose } from "@/components/icons";
import { usePersonaSettings, recordProjectVisit } from "@/lib/act-as";
import { activityTitle, isPausedWorker } from "@/lib/chat/background-activity";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { personaStatus, personaWorkerActive } from "@/lib/persona-presentation";
import {
  useAgentList,
  useAgentsError,
  useDiscoveryProjects,
  useTotWorking,
  useStoreSelector,
} from "@/state/selectors";
import { cn } from "@/lib/utils";
import { useDirectChat } from "./chat-context";

const row =
  "flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui hover:bg-sidebar-accent focus-ring max-sm:min-h-11";
const heading = "mb-1 px-2.5 text-ui-2xs font-medium text-muted-foreground";

export function ChannelNavigation({
  name,
  selected,
  onSelect,
  onClose,
  onThreadOpen,
}: {
  name: string;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onClose: () => void;
  onThreadOpen: () => void;
}) {
  const catalog = usePersonaSettings();
  const agents = useAgentList();
  const error = useAgentsError();
  const loaded = useStoreSelector((s) => s.agents !== null && s.agents !== undefined);
  const totWorking = useTotWorking();
  const projects = useDiscoveryProjects();
  const nav = useContext(LocalNavigationContext);
  const session = useDirectChat();
  const bots = catalog.items.filter((bot) => bot.projectBot);
  const activity = agents.filter(
    (agent) =>
      agent.environmentId === session?.environmentId &&
      agent.threadId !== session?.thread.threadId &&
      (agent.ownedByTot ||
        bots.some(
          (bot) =>
            bot.threadId === agent.threadId ||
            bot.workers?.some((w) => w.threadId === agent.threadId),
        )) &&
      (agent.attention || personaWorkerActive(agent.status) || isPausedWorker(agent)),
  );
  const visibleThreads = new Set(activity.map((a) => a.threadId));
  const linkedWorkers = bots.flatMap((bot) =>
    (bot.workers ?? []).flatMap((worker) => {
      if (
        visibleThreads.has(worker.threadId) ||
        (!personaWorkerActive(worker.status) && worker.status !== "paused" && !worker.paused && !worker.attention)
      )
        return [];
      visibleThreads.add(worker.threadId);
      return [{ bot, worker }];
    }),
  );
  return (
    <nav
      aria-label="Conversations and activity"
      className="flex h-full min-h-0 flex-col px-2 pb-3 text-sidebar-foreground"
    >
      <div className="flex h-12 shrink-0 items-center justify-end">
        <Row
          aria-label="Close sidebar"
          className="rounded-md p-2 text-muted-foreground hover:bg-sidebar-accent"
          onClick={onClose}
        >
          <PanelLeftClose className="size-4" />
        </Row>
      </div>
      <Row
        className={cn(row, selected === null && "tot-channel-selected font-medium")}
        aria-current={selected === null ? "page" : undefined}
        onClick={() => onSelect(null)}
      >
        <Companion className="size-5" motion={false} />
        <span className="flex-1">{name}</span>
        {totWorking && <span className="text-ui-2xs text-muted-foreground">Working</span>}
      </Row>
      <div className="min-h-0 overflow-y-auto">
        <section className="mt-6">
          <h2 className={heading}>Project channels</h2>
          <div className="tot-chrome-well space-y-px rounded-xl p-1 empty:hidden">
            {bots.map((bot) => {
              const project = projects.find((p) => p.id === bot.projectId);
              const status = personaStatus(bot);
              const active =
                bot.workers?.filter((worker) => personaWorkerActive(worker.status)).length ?? 0;
              return (
                <Row
                  key={bot.id}
                  aria-current={selected === bot.id ? "page" : undefined}
                  className={cn(row, selected === bot.id && "tot-channel-selected font-medium")}
                  onClick={() => {
                    onSelect(bot.id);
                    recordProjectVisit({ id: bot.id });
                  }}
                >
                  <ProjectFavicon project={project} className="size-4" />
                  <span className="flex-1 truncate">{bot.name}</span>
                  {active > 0 && !catalog.error && (
                    <span
                      className="shrink-0 text-ui-2xs text-muted-foreground"
                      title={active + (active === 1 ? " active worker" : " active workers")}
                    >
                      {active} active
                    </span>
                  )}
                  {!catalog.error && status.state !== "ready" && (
                    <span
                      role="img"
                      aria-label={status.label}
                      title={status.label}
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        status.state === "attention" ? "bg-(--tot-waiting)" : "bg-primary",
                      )}
                    />
                  )}
                </Row>
              );
            })}
          </div>
          {catalog.error ? (
            <Row className={row} onClick={() => void refreshPersonas()}>
              Retry loading channels
            </Row>
          ) : (
            !bots.length && (
              <p className={heading}>
                {catalog.loaded ? "No project channels yet" : "Loading channels…"}
              </p>
            )
          )}
        </section>
        <section className="mt-6 border-t border-sidebar-border pt-4">
          <h2 className={heading}>In progress</h2>
          {error && !activity.length && !linkedWorkers.length ? (
            <p className={heading}>Activity unavailable</p>
          ) : !activity.length && !linkedWorkers.length ? (
            <p className={heading}>
              {loaded && catalog.loaded ? "No active work" : "Loading activity…"}
            </p>
          ) : (
            activity.map((agent) => {
              const project = projects.find((p) => p.id === agent.projectId);
              const state = agent.attention
                ? "Needs you"
                : isPausedWorker(agent)
                  ? "Paused"
                  : agent.status === "running"
                    ? "Working"
                    : agent.status;
              return (
                <Row
                  key={agent.threadId}
                  className={row}
                  onClick={() => {
                    if (agent.projectId && agent.environmentId) recordProjectVisit({ projectId: agent.projectId, environmentId: agent.environmentId });
                    nav?.thread(agent.threadId, agent.environmentId ?? undefined, agent);
                    onThreadOpen();
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{activityTitle(agent.title, project)}</span>
                    <span
                      className={cn(
                        "block truncate text-ui-2xs",
                        agent.attention ? "text-(--tot-waiting)" : "text-muted-foreground",
                      )}
                    >
                      {[project?.title ?? agent.projectTitle, state].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </Row>
              );
            })
          )}
          {linkedWorkers.map(({ bot, worker }) => (
            <Row
              key={worker.threadId}
              className={row}
              onClick={() => {
                recordProjectVisit({ id: bot.id });
                nav?.thread(worker.threadId, session?.environmentId);
                onThreadOpen();
              }}
            >
              <span className="min-w-0">
                <span className="block truncate">{worker.title}</span>
                <span className="block truncate text-ui-2xs text-muted-foreground">
                  {bot.name} · {worker.attention ? "Needs you" : worker.paused ? "Paused" : worker.status === "running" ? "Working" : worker.status}
                </span>
              </span>
            </Row>
          ))}
        </section>
      </div>
    </nav>
  );
}
