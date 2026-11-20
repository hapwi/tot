// Inset, attached utility surface adapted from T3 Code ComposerBanner/ComposerTasksBadge
// (MIT, see vendor/t3/LICENSE): one-line header with count and chevron above the composer.
import { useContext, useEffect, useRef, useState } from "react";
import { probe } from "@/lib/profile-probe";
import { useWarmThread } from "@/hooks/use-native-thread";
import {
  ChevronDownIcon,
  LayersIcon,
  MessageCircleQuestionIcon,
  PlayIcon,
  SquareIcon,
  TelescopeIcon,
} from "@/components/icons";

import { PendingInputPanel } from "@/components/pending-input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { useTotStore } from "@/state/tot-store";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { Button } from "@/components/ui/button";
import type { Agent, Project } from "@/lib/api";
import { cn } from "@/lib/utils";
import { orderAgents } from "../../../src/agent-order";
import { isAgentExecuting } from "../../../src/work-execution";
import { AgentElapsed, ProjectFavicon } from "@/components/agent-task";
import { ProviderIcon } from "@/components/provider-icon";
import { providerLabel } from "@/lib/provider-label";
import { isScratch } from "@/lib/scratch-project";
import { Spinner } from "@/components/ui/spinner";
import { confirmedStop, preserveEditorFocus } from "@/lib/confirmed-stop";
import {
  useAgentList,
  useAgentsError,
  useAgentsSummary,
  type AgentsSummary,
} from "@/state/selectors";
import { requestQuestionFocus, toggleAgentBar, useUiState } from "@/state/ui-store";

const MAX_ICONS = 3;
const runKey = (agent: Agent) =>
  JSON.stringify([agent.environmentId ?? "primary", agent.threadId, agent.runId]);

/** The start T3 reported for each exact run is kept when a later partial read omits it. */
function useStableStarts(agents: Agent[]) {
  const starts = useRef(new Map<string, string>());
  const live = new Set(agents.map(runKey));
  for (const key of starts.current.keys()) if (!live.has(key)) starts.current.delete(key);
  return orderAgents(
    agents.map((agent) => {
      const key = runKey(agent);
      const known = starts.current.get(key);
      if (agent.startedAt && !known) starts.current.set(key, agent.startedAt);
      return known && known !== agent.startedAt ? { ...agent, startedAt: known } : agent;
    }),
  );
}

function barLabel(summary: AgentsSummary, open: boolean) {
  const needs = summary.questions
    ? `${summary.questions} ${summary.questions === 1 ? "needs" : "need"} your answer`
    : "";

  return `Running agents: ${summary.count} ${summary.count === 1 ? "agent" : "agents"}${needs ? `, ${needs}` : ""}. ${open ? "Hide" : "Show"} list`;
}

function ProviderMarks({ providers, compact = true }: { providers: string[]; compact?: boolean }) {
  const shown = providers.slice(0, MAX_ICONS);
  const extra = providers.length - shown.length;
  return (
    <span className="flex items-center gap-1.5" aria-hidden>
      {shown.map((driver) => (
        <ProviderIcon
          key={driver}
          driverKind={driver === "unknown" ? null : driver}
          className={compact ? "size-3.5" : "size-4"}
        />
      ))}
      {extra > 0 && <span className="tabular-nums">+{extra}</span>}
    </span>
  );
}

/**
 * Attention is its own control. It moves focus to the waiting question in the questions panel and
 * never touches the bar's open state. Approvals stay in T3, so only questions get a chip.
 */
function AttentionChip({ summary }: { summary: AgentsSummary }) {
  if (!summary.questions) return null;
  const label = summary.questions === 1 ? "Answer" : `${summary.questions} to answer`;
  const name =
    summary.questions === 1
      ? `Answer the question from ${summary.questionTitle ?? "an agent"}`
      : `Go to ${summary.questions} questions that need your answer`;
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      onPointerDown={preserveEditorFocus}
      onClick={() => {
        if (summary.questionKey) requestQuestionFocus(summary.questionKey);
      }}
      className="relative z-10 flex h-6 shrink-0 items-center gap-1 rounded-md bg-(--tot-waiting)/15 px-2 text-xs font-medium text-(--tot-waiting) outline-none hover:bg-(--tot-waiting)/25 focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <MessageCircleQuestionIcon aria-hidden className="size-3" />
      {label}
    </button>
  );
}

export function RunningAgents({
  projects,
  onOpen,
  onChanged,
  native = false,
}: {
  projects: Project[];
  onOpen: (agent: Agent) => void;
  onChanged: () => Promise<unknown>;
  native?: boolean;
}) {
  probe("RunningAgents", "agents-bar");
  const summary = useAgentsSummary();
  const open = useUiState((state) => state.agentBarOpen);
  const error = useAgentsError();
  if (!summary.count) return null;

  const providers = summary.providers.split(",").filter(Boolean);
  const countText = `${summary.count} ${summary.count === 1 ? "agent" : "agents"}`;
  return (
    <section
      aria-label="Running agents"
      data-slot="agents-dock"
      data-open={open || undefined}
      className={cn(
        "pointer-events-auto text-xs",
        native
          ? "px-1"
          : "mx-5 rounded-t-xl border border-b-0 border-border/80 bg-(--tot-composer-surface) px-1 pt-0.5 pb-0.5 sm:mx-7",
      )}
    >
      <div className="relative flex h-8 items-center">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="agents-dock-rows"
          aria-label={barLabel(summary, open)}
          onClick={toggleAgentBar}
          onPointerDown={preserveEditorFocus}
          className="flex h-full w-full items-center gap-2 rounded-md pr-2 pl-2 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
        >
          <span className="font-medium tabular-nums">{countText}</span>
          <ProviderMarks providers={providers} />
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "ml-auto size-3.5 transition-transform motion-reduce:transition-none",
              !open && "rotate-180",
            )}
          />
        </button>
        {/* Sits over the empty part of the toggle, before the chevron; it is not inside the toggle button. */}
        <div className="absolute inset-y-0 right-7 flex items-center">
          <AttentionChip summary={summary} />
        </div>
      </div>
      <div id="agents-dock-rows" hidden={!open}>
        {open && <AgentRows projects={projects} onOpen={onOpen} onChanged={onChanged} />}
      </div>
      {error && (
        <p role="alert" className="truncate px-2 pb-0.5 text-destructive" title={error}>
          {error}
        </p>
      )}
    </section>
  );
}

/** Mounted only while the bar is open, so a closed bar owns no rows and no timers. */
function AgentRows({
  projects,
  onOpen,
  onChanged,
  layout = "dock",
}: {
  projects: Project[];
  onOpen: (agent: Agent) => void;
  onChanged: () => Promise<unknown>;
  layout?: "dock" | "menu";
}) {
  const store = useTotStore();
  const agents = useStableStarts(useAgentList().filter(isAgentExecuting));
  const [pending, setPending] = useState(new Set<string>());
  const pendingRef = useRef(new Set<string>());
  const [actionError, setActionError] = useState("");

  async function act(agent: Agent) {
    const key = runKey(agent);
    if (!agent.runId || pendingRef.current.has(key)) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    setActionError("");
    try {
      const input = {
        threadId: agent.threadId,
        runId: agent.runId,
        ...(agent.environmentId ? { environmentId: agent.environmentId } : {}),
      };
      if (agent.resumable) {
        await store.resumeAgent(agent);
        return;
      }
      await confirmedStop("/api/agent/stop", input);
      await onChanged();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "The run could not be updated.");
    } finally {
      pendingRef.current.delete(key);
      setPending(new Set(pendingRef.current));
    }
  }

  return (
    <>
      {/* Two rows always fit; more scroll inside this box so the dock never grows past the composer's room. */}
      <div
        className={
          layout === "dock"
            ? "max-h-[clamp(4.5rem,calc(var(--tot-viewport-height,100svh)*0.26),15rem)] overflow-y-auto overscroll-contain"
            : undefined
        }
      >
        <ul className="flex flex-col gap-0.5">
          {agents.map((agent) => (
            <AgentRow
              layout={layout}
              key={runKey(agent)}
              agent={agent}
              projects={projects}
              busy={pending.has(runKey(agent))}
              onOpen={onOpen}
              onAct={act}
            />
          ))}
        </ul>
      </div>
      {actionError && (
        <p role="alert" className="truncate px-2 pb-0.5 text-destructive" title={actionError}>
          {actionError}
        </p>
      )}
    </>
  );
}

function dockScope(agent: Agent, projects: Project[]) {
  const project = projects.find((project) => project.id === agent.projectId);
  // T3's scratch "project" is not a repository: lead with the task and label it Workspace.
  const general = !agent.projectId || (project ? isScratch(project) : false);
  const scope = general ? "Workspace" : (project?.title ?? agent.projectTitle ?? "Project");
  return { project, general, research: agent.role === "research", scope };
}

function dockScopeIcon(general: boolean, research: boolean, project: Project | undefined) {
  if (!general) return <ProjectFavicon project={project} className="size-4" />;
  if (research) return <TelescopeIcon className="size-4 text-muted-foreground" />;
  return <LayersIcon className="size-4 text-muted-foreground" />;
}

function dockActionIcon(busy: boolean, resumable?: boolean) {
  if (busy) return <Spinner className="size-3" />;
  if (resumable) return <PlayIcon className="size-3" />;
  return <SquareIcon className="size-2.5 fill-current" />;
}

function dockActionLabel(busy: boolean, resumable: boolean | undefined, title: string) {
  const verb = busy ? (resumable ? "Continuing" : "Stopping") : resumable ? "Continue" : "Stop";
  return `${verb} ${title}`;
}

function dockActionTitle(resumable: boolean | undefined, title: string) {
  return resumable ? "Continue this interrupted run in the same thread" : `Stop ${title}`;
}

type RowProps = {
  agent: Agent;
  projects: Project[];
  busy: boolean;
  onOpen: (agent: Agent) => void;
  onAct: (agent: Agent) => void;
};

function AgentRow({ layout, ...props }: RowProps & { layout: "dock" | "menu" }) {
  return layout === "menu" ? <MenuRow {...props} /> : <DockRow {...props} />;
}

/** The header popover's roomier row: task over its project, provider and elapsed time. */
function MenuRow({ agent, projects, busy, onOpen, onAct }: RowProps) {
  const warm = useWarmThread();
  const { project, general, research, scope } = dockScope(agent, projects);
  return (
    <li className="group/row flex items-center gap-1 rounded-lg pr-1.5 hover:bg-accent/60">
      <button
        type="button"
        onClick={() => onOpen(agent)}
        onPointerEnter={() => warm(agent)}
        onFocus={() => warm(agent)}
        aria-label={`Open ${agent.title}, ${scope}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/60"
          aria-hidden
        >
          {dockScopeIcon(general, research, project)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm text-foreground">{agent.title}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <ProviderIcon
              driverKind={agent.driverKind}
              label={providerLabel(agent.driverKind)}
              className="size-3"
            />
            <span className="truncate">{scope}</span>
            <span aria-hidden>·</span>
            <span className="shrink-0 tabular-nums">
              <AgentElapsed status={agent.status} startedAt={agent.startedAt} />
            </span>
          </span>
        </span>
      </button>
      <button
        type="button"
        disabled={!agent.runId || busy}
        onClick={() => onAct(agent)}
        aria-label={dockActionLabel(busy, agent.resumable, agent.title)}
        aria-busy={busy}
        title={dockActionTitle(agent.resumable, agent.title)}
        className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50 [@media(pointer:coarse)]:size-11"
      >
        {dockActionIcon(busy, agent.resumable)}
      </button>
    </li>
  );
}

function DockRow({ agent, projects, busy, onOpen, onAct }: RowProps) {
  const warm = useWarmThread();
  const { project, general, research, scope } = dockScope(agent, projects);
  return (
    <li className="group/row grid min-h-8 grid-cols-[minmax(0,1fr)_1.75rem] [@media(pointer:coarse)]:grid-cols-[minmax(0,1fr)_2.75rem] items-center rounded-md hover:bg-accent/50">
      <button
        type="button"
        onClick={() => onOpen(agent)}
        onPointerEnter={() => warm(agent)}
        onFocus={() => warm(agent)}
        aria-label={`Open ${agent.title}, ${scope}`}
        className="grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-1 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      >
        <span className="flex justify-center" aria-hidden>
          {dockScopeIcon(general, research, project)}
        </span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-ui text-foreground/90">{agent.title}</span>
          <span className="max-w-[9rem] shrink-0 truncate text-muted-foreground max-sm:hidden">
            {scope}
          </span>
        </span>
        <span className="flex items-center gap-2 pr-1 pl-1">
          <ProviderIcon
            driverKind={agent.driverKind}
            label={providerLabel(agent.driverKind)}
            className="size-3.5"
          />
          <span className="min-w-[3.25rem] text-right">
            <AgentElapsed status={agent.status} startedAt={agent.startedAt} />
          </span>
        </span>
      </button>
      <button
        type="button"
        disabled={!agent.runId || busy}
        onClick={() => onAct(agent)}
        onPointerDown={preserveEditorFocus}
        aria-label={dockActionLabel(busy, agent.resumable, agent.title)}
        aria-busy={busy}
        title={dockActionTitle(agent.resumable, agent.title)}
        className="flex size-7 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50"
      >
        {dockActionIcon(busy, agent.resumable)}
      </button>
    </li>
  );
}

export function AgentsPopover() {
  const summary = useAgentsSummary();
  const projects = useDiscoveryProjects();
  const requests = useStoreSelector((state) => state.pendingInputs);
  const store = useTotStore();
  const navigation = useContext(LocalNavigationContext);
  const error = useAgentsError();
  const [open, setOpen] = useState(false);
  // Cleanup removes both listeners from the same captured iframe documents.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    if (!open) return;
    // The native chat is a same-origin frame, so its pointer events never reach Radix's document listener.
    const frames = [...document.querySelectorAll("iframe")].flatMap((frame) =>
      frame.contentDocument ? [frame.contentDocument] : [],
    );
    const close = () => setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    for (const frame of frames) {
      frame.addEventListener("pointerdown", close, true);
      frame.addEventListener("keydown", escape);
    }
    return () => {
      for (const frame of frames) {
        frame.removeEventListener("pointerdown", close, true);
        frame.removeEventListener("keydown", escape);
      }
    };
  }, [open]);
  if (!summary.count && !requests.length && !error) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="floating"
              size="floating"
              className="w-auto min-w-7 gap-1.5 px-1.5"
              aria-label={`${summary.live} running agents${requests.length ? `, ${requests.length} need input` : ""}`}
            >
              <ProviderMarks
                providers={summary.providers.split(",").filter(Boolean)}
                compact={false}
              />
              <span className="tabular-nums">{summary.live}</span>
              {requests.length > 0 && (
                <MessageCircleQuestionIcon className="size-3.5 text-(--tot-waiting)" />
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {summary.live === 1 ? "1 agent running" : `${summary.live} agents running`}
          {requests.length > 0 && (
            <span className="text-(--tot-waiting)">
              {" "}
              · {requests.length} {requests.length === 1 ? "needs" : "need"} you
            </span>
          )}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
      insideMiniChat
        align="end"
        sideOffset={8}
        className="max-h-[min(32rem,70dvh)] w-[min(24rem,calc(100vw-2rem))] gap-1 overflow-y-auto p-1.5 text-xs"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex items-baseline justify-between px-2.5 pt-1.5 pb-1">
          <h2 className="text-sm font-medium">Agents</h2>
          <span className="text-muted-foreground tabular-nums">
            {summary.live} running
            {requests.length > 0 && ` · ${requests.length} waiting`}
          </span>
        </div>
        <PendingInputPanel requests={requests} onChanged={store.refresh} />
        <AgentRows
          layout="menu"
          projects={projects}
          onOpen={(agent) => {
            setOpen(false);
            navigation?.thread(agent.threadId, agent.environmentId ?? undefined, agent);
          }}
          onChanged={async () => {
            await Promise.all([store.loadAgents(), store.refresh()]);
          }}
        />
        {error && (
          <p role="alert" className="px-2 text-destructive">
            {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
