import { useContext, type ReactNode } from "react";
import { ProjectDevLinks } from "@/components/workbench/project-dev-links";
import { Button } from "@/components/ui/button";
import { personaThreads } from "@/lib/persona-presentation";
import { MessageCircleIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { AgentElapsed } from "@/components/agent-task";
import { Spinner } from "@/components/ui/spinner";
import type { PersonaSummary } from "@/lib/act-as";
import type { Agent } from "@/lib/api";
import { isPausedWorker } from "@/lib/chat/background-activity";
import {
  workspaceGroups,
  workspaceSummary,
  type WorkerSignal,
  type WorkspaceGroup,
  type WorkspaceRow,
} from "@/lib/chat/workspace-activity";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { providerLabel } from "@/lib/provider-label";
import { cn } from "@/lib/utils";

/** Exact native threads in this chat's environment, keyed by thread id. */
export function nativeThreads(agents: readonly Agent[], environmentId: string | undefined) {
  return new Map(
    agents
      .filter((agent) => Boolean(environmentId) && agent.environmentId === environmentId)
      .map((agent) => [agent.threadId, agent]),
  );
}

const signal = (agent: Agent | undefined): WorkerSignal | undefined =>
  agent && {
    status: agent.status,
    runId: agent.runId,
    paused: isPausedWorker(agent),
    attention: agent.attention ?? null,
    title: agent.title,
    provider: agent.driverKind ?? null,
    startedAt: agent.startedAt ?? null,
  };

/** One project's named workspaces joined with native run state. */
export function projectWorkspaceGroups(
  persona: PersonaSummary,
  threads: ReadonlyMap<string, Agent>,
  live: boolean,
) {
  const roots = new Set(personaThreads(persona).map((root) => root.threadId));
  return workspaceGroups({
    teams: persona.teams,
    previews: persona.workspacePreviewActivity,
    worker: (threadId, owner) => {
      const agent = live ? threads.get(threadId) : undefined;
      if (!agent?.parentThreadId || agent.projectId !== persona.projectId) return undefined;
      const parent = agent.parentThreadId;
      return (owner ? parent === owner : roots.has(parent))
        ? signal(agent)
        : undefined;
    },
    live,
    projectName: persona.name,
  });
}

/** Status-only view kept for callers without native state; never claims a worker is running. */
export const hasWorkspaceActivity = (persona: PersonaSummary) =>
  Boolean(workspaceSummary(projectWorkspaceGroups(persona, new Map(), false)));

export function workspaceCardLabel(persona: PersonaSummary) {
  return (
    workspaceSummary(projectWorkspaceGroups(persona, new Map(), false))?.label ??
    `${persona.name} workspace`
  );
}

const quiet = new Set(["stale", "unknown"]);

function WorkspaceRowView({
  row,
  agent,
  disabled,
  rowClassName,
  onOpen,
  onOpenPreview,
  action,
}: {
  row: WorkspaceRow;
  agent?: Agent;
  disabled: boolean;
  rowClassName: string;
  onOpen: (threadId: string) => void;
  onOpenPreview?: () => void;
  action?: ReactNode;
}) {
  const open =
    row.kind === "preview"
      ? onOpenPreview
      : row.threadId
        ? () => onOpen(row.threadId!)
        : undefined;
  const driver = row.provider ?? agent?.driverKind ?? undefined;
  const needs = row.tone === "attention" || row.tone === "action";
  return (
    <div className="flex min-w-0 items-center">
      <button
        type="button"
        disabled={disabled || !open}
        onClick={open}
        title={row.detail}
        className={cn(rowClassName, "flex-1", quiet.has(row.tone) && "opacity-70")}
      >
        <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
          {driver ? (
            <ProviderIcon driverKind={driver} label={providerLabel(driver)} />
          ) : (
            <MessageCircleIcon aria-hidden className="size-4" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui" title={row.title}>
            {row.title}
          </span>
          <span
            className={cn(
              "flex items-center gap-1.5 text-ui-xs",
              needs ? "text-(--tot-waiting)" : "text-muted-foreground",
            )}
          >
            {row.running && <Spinner aria-hidden className="size-3" />}
            <span className="truncate">
              {[row.label, !quiet.has(row.tone) && (row.model ?? agent?.model), !quiet.has(row.tone) && agent?.reasoning?.effort]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {row.running && row.startedAt && (
              <AgentElapsed status="running" startedAt={row.startedAt} />
            )}
          </span>
        </span>
      </button>
      {action}
    </div>
  );
}

/**
 * Each named workspace lists its owner and contributors once, beneath its heading, in the same
 * row language as the project's own workers. Rows open the native thread; previews open the
 * workspace preview. File inventories stay in the threads, not in this compact card.
 */
export function ProjectWorkspaceDetails({
  groups,
  agentFor,
  disabled,
  rowClassName,
  onOpen,
  onOpenPreview,
  action,
}: {
  groups: readonly WorkspaceGroup[];
  agentFor: (threadId: string) => Agent | undefined;
  disabled: boolean;
  rowClassName: string;
  onOpen: (threadId: string) => void;
  onOpenPreview?: () => void;
  action?: (row: WorkspaceRow, agent: Agent | undefined) => ReactNode;
}) {
  return (
    <>
      {groups.map((group) => (
        <section
          key={group.id}
          aria-label={`${group.title} workspace`}
          className="flex flex-col gap-0.5 pt-1.5"
        >
          {group.showTitle && (
            <h3
              className="truncate px-2 pb-0.5 text-ui-xs font-medium text-muted-foreground"
              title={group.title}
            >
              {group.title}
            </h3>
          )}
          {group.rows.map((row) => {
            const agent = row.threadId ? agentFor(row.threadId) : undefined;
            return (
              <WorkspaceRowView
                key={row.id}
                row={row}
                agent={agent}
                disabled={disabled}
                rowClassName={rowClassName}
                onOpen={onOpen}
                onOpenPreview={onOpenPreview}
                action={action?.(row, agent)}
              />
            );
          })}
        </section>
      ))}
    </>
  );
}

/** Places to go for a project: dev links and an available preview. Not a status. */
export function ProjectEntryPoints({
  persona,
  close,
  preview,
}: {
  persona: PersonaSummary;
  close: () => void;
  /** Show the preview entry when the project has one available. */
  preview: boolean;
}) {
  const navigation = useContext(LocalNavigationContext);
  const projectId = persona.projectId;
  if (!projectId) return null;
  return (
    <section aria-label={`${persona.name} links`} className="empty:hidden">
      <ProjectDevLinks projectId={projectId} onOpen={close} />
      {preview && navigation?.workspacePreview && (
        <Button variant="ghost" size="sm" onClick={() => {
          close();
          navigation.workspacePreview!(projectId);
        }}>
          Open workspace preview
        </Button>
      )}
    </section>
  );
}
