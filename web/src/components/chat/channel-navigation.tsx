import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button as Row } from "@ui-sdk/react/button";
import { ProjectFavicon } from "@/components/agent-task";
import { Companion } from "@/components/companion";
import { PanelLeftClose } from "@/components/icons";
import {
  canPinProjects,
  isProjectPinPending,
  recordProjectVisit,
  refreshPersonas,
  setProjectPinned,
  usePersonaSettings,
} from "@/lib/act-as";
import { sortProjectBots } from "@/lib/project-pin";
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
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 8;

type ProjectMenuState = {
  id: string;
  x: number;
  y: number;
};

type PinErrorState = {
  id: string;
  name: string;
  desired: boolean;
  message: string;
};

function ProjectPinGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path
        d="M9.8 2.4L13.6 6.2M10.4 3.4L7.7 6.1C6.5 5.8 5.2 6.1 4.3 7.0L9.0 11.7C9.9 10.8 10.2 9.5 9.9 8.3L12.6 5.6M6.6 9.4L2.8 13.2"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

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
  const bots = sortProjectBots(catalog.items.filter((bot) => bot.projectBot));
  const [menu, setMenu] = useState<ProjectMenuState | null>(null);
  const [pinError, setPinError] = useState<PinErrorState | null>(null);
  const menuItemRef = useRef<HTMLButtonElement | null>(null);
  const longPressRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
  } | null>(null);
  const suppressClickRef = useRef<string | null>(null);

  const cancelLongPress = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  const menuBot = menu ? bots.find((bot) => bot.id === menu.id) ?? null : null;

  useEffect(() => {
    if (!menuBot) return;
    menuItemRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenu(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuBot]);

  const openMenu = useCallback((id: string, x: number, y: number) => {
    const viewportW = typeof window !== "undefined" ? window.innerWidth : 360;
    const viewportH = typeof window !== "undefined" ? window.innerHeight : 640;
    const clampedX = Math.max(8, Math.min(x, Math.max(8, viewportW - 204)));
    const clampedY = Math.max(8, Math.min(y, Math.max(8, viewportH - 76)));
    setMenu({ id, x: clampedX, y: clampedY });
  }, []);

  const togglePin = useCallback(async (id: string, botName: string, desired: boolean) => {
    setMenu(null);
    setPinError((current) => (current?.id === id ? null : current));
    try {
      await setProjectPinned({ id }, desired);
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : "Could not reach the Tot host.";
      setPinError({ id, name: botName, desired, message });
    }
  }, []);

  const writable = canPinProjects();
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
      <div className="no-scrollbar min-h-0 overflow-y-auto overscroll-contain">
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
                  data-project-id={bot.id}
                  data-pinned={bot.pinned ? "true" : "false"}
                  aria-current={selected === bot.id ? "page" : undefined}
                  aria-haspopup="menu"
                  className={cn(
                    row,
                    "select-none",
                    selected === bot.id && "tot-channel-selected font-medium",
                  )}
                  style={{ WebkitTouchCallout: "none" }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openMenu(bot.id, event.clientX, event.clientY);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                      event.preventDefault();
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      openMenu(bot.id, rect.left + 16, rect.bottom + 4);
                    }
                  }}
                  onTouchStart={(event) => {
                    if (event.touches.length !== 1) {
                      cancelLongPress();
                      return;
                    }
                    const touch = event.touches[0]!;
                    const x = touch.clientX;
                    const y = touch.clientY;
                    cancelLongPress();
                    longPressRef.current = {
                      x,
                      y,
                      timer: setTimeout(() => {
                        longPressRef.current = null;
                        suppressClickRef.current = bot.id;
                        openMenu(bot.id, x, y);
                      }, LONG_PRESS_MS),
                    };
                  }}
                  onTouchMove={(event) => {
                    const activeTouch = longPressRef.current;
                    const touch = event.touches[0];
                    if (!activeTouch || !touch) return;
                    if (
                      Math.hypot(touch.clientX - activeTouch.x, touch.clientY - activeTouch.y) >
                      LONG_PRESS_SLOP_PX
                    ) {
                      cancelLongPress();
                    }
                  }}
                  onTouchEnd={cancelLongPress}
                  onTouchCancel={cancelLongPress}
                  onClick={() => {
                    if (suppressClickRef.current === bot.id) {
                      suppressClickRef.current = null;
                      return;
                    }
                    onSelect(bot.id);
                    recordProjectVisit({ id: bot.id });
                  }}
                >
                  <ProjectFavicon project={project} className="size-4" />
                  <span className="flex-1 truncate">{bot.name}</span>
                  {bot.pinned && (
                    <span
                      data-slot="project-pin-icon"
                      role="img"
                      aria-label="Pinned"
                      title="Pinned"
                      className="inline-flex shrink-0 items-center text-muted-foreground/75"
                    >
                      <ProjectPinGlyph className="size-3" />
                    </span>
                  )}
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
          {pinError && (
            <div
              role="alert"
              data-slot="pin-error-banner"
              className="mt-2 rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-2.5 py-2 text-ui-2xs text-(--tot-waiting)"
            >
              <p>
                Couldn’t {pinError.desired ? "pin" : "unpin"} {pinError.name}. {pinError.message}
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <button
                  type="button"
                  data-slot="retry-pin"
                  className="rounded px-1.5 py-0.5 font-medium text-primary hover:bg-sidebar-accent focus-ring"
                  onClick={() => void togglePin(pinError.id, pinError.name, pinError.desired)}
                >
                  Retry
                </button>
                <button
                  type="button"
                  data-slot="dismiss-pin-error"
                  className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-sidebar-accent focus-ring"
                  onClick={() => setPinError(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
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
        {menu && menuBot && (
          <div
            data-slot="project-menu-layer"
            className="fixed inset-0 z-50"
            onClick={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu(null);
            }}
          >
            <div
              role="menu"
              data-slot="project-context-menu"
              aria-label={`${menuBot.name} actions`}
              style={{ left: menu.x, top: menu.y }}
              className="fixed min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                ref={menuItemRef}
                type="button"
                role="menuitem"
                data-slot="project-menu-pin"
                disabled={!writable || isProjectPinPending(menuBot.id)}
                className={cn(
                  "flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-ui max-sm:min-h-11",
                  writable && !isProjectPinPending(menuBot.id)
                    ? "hover:bg-accent focus-ring"
                    : "cursor-not-allowed text-muted-foreground opacity-60",
                )}
                onClick={() => void togglePin(menuBot.id, menuBot.name, !menuBot.pinned)}
              >
                <ProjectPinGlyph className="size-3.5 text-muted-foreground" />
                <span>{menuBot.pinned ? "Unpin project" : "Pin project"}</span>
              </button>
              {!writable && (
                <p className="px-2.5 pb-1 pt-0.5 text-ui-2xs text-muted-foreground">
                  Read-only connection
                </p>
              )}
            </div>
          </div>
        )}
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
