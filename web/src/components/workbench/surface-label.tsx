import { useState, type ReactNode } from "react";
import {
  CalendarClockIcon,
  FileTextIcon,
  FlagIcon,
  GlobeIcon,
  PlusIcon,
  ListChecksIcon,
  MessageCircleIcon,
  SparklesIcon,
} from "@/components/icons";

import { hasLiveExecution, isAgentExecuting } from "../../../../src/work-execution";
import type { Surface } from "@/lib/workbench";
import type { Project } from "@/lib/api";
import { isScratch } from "@/lib/scratch-project";
import { useAgentList, useDiscoveryProjects, useWork, useStoreSelector } from "@/state/selectors";
import { useDesktopTab } from "@/state/desktop-store";
import { usePreferences } from "@/components/preferences";
import { ProjectFavicon } from "@/components/agent-task";
import { useSharedBrowsers, useSharedBrowserState } from "./shared-browser-context";
import { browserTitle, browserAddress } from "@/lib/browser/types";

export type SurfaceLabel = {
  label: string;
  icon: ReactNode;
  live?: boolean;
  /** A small muted mark after the label, such as the project a browser tab belongs to. */
  badge?: string;
  /** Hover text with the detail the tab has no room for. */
  title?: string;
};

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

function TabFavicon({ src }: { src: string | null | undefined }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src || !/^(https?|data):/i.test(src)) return <GlobeIcon />;
  return (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      className="size-3.5 rounded-md object-contain"
      onError={() => setFailed(src)}
    />
  );
}

function browserLabel(
  surface: Extract<Surface, { kind: "browser" }>,
  tab: ReturnType<typeof useDesktopTab>,
  projects: Project[],
  name: string,
): SurfaceLabel {
  const project = projects.find((item) => item.id === (tab?.projectId ?? surface.projectId));
  const held = tab?.controlledBy === "tot";
  const marked = held || (tab?.origin === "tot" && tab.controlledBy !== "you");
  return {
    label: tab ? tab.title.trim() || hostOf(tab.url) || "New tab" : "New tab",
    // A tab Tot opened carries a small mark on its icon instead of a line under the toolbar.
    icon: marked ? (
      <span className="relative flex size-full items-center justify-center">
        <TabFavicon src={tab.favicon} />
        {/* Top corner: the bottom one shows a loading tab's live dot. */}
        <span className="absolute -top-1 -right-0.5 flex size-2.5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-[1.5px] ring-background">
          <SparklesIcon aria-hidden className="size-1.5!" />
        </span>
      </span>
    ) : (
      <TabFavicon src={tab?.favicon} />
    ),
    live: Boolean(tab?.loading),
    badge: project ? (isScratch(project) ? "Workspace" : project.title) : undefined,
    title:
      [
        held ? `Controlled by ${name}` : tab?.origin === "tot" ? `Opened by ${name}` : null,
        tab?.url,
      ]
        .filter(Boolean)
        .join(" · ") || undefined,
  };
}

function projectLabel(
  surface: Extract<Surface, { kind: "project" | "file" }>,
  projects: Project[],
): SurfaceLabel {
  const project = projects.find((item) => item.id === surface.projectId);
  if (surface.kind === "project")
    return {
      label: project?.title ?? "Project",
      icon: <ProjectFavicon project={project} className="size-3.5" />,
    };
  return {
    label: baseName(surface.path),
    icon: <FileTextIcon />,
    badge: project?.title,
    title: `${project?.title ?? "Project"} · ${surface.path}`,
  };
}

function workLabel(
  surface: Extract<Surface, { kind: "work" | "coordinator" }>,
  work: ReturnType<typeof useWork>,
  taskTitle: string | undefined,
): SurfaceLabel {
  const live = Boolean(work && hasLiveExecution(work));
  if (surface.kind === "coordinator") return { label: "Tot activity", icon: <FlagIcon />, live };
  return {
    label: taskTitle ?? (work ? work.request.split("\n")[0] : "Task"),
    icon: <ListChecksIcon />,
    live,
  };
}

function otherLabel(
  surface: Extract<Surface, { kind: "routines" | "launcher" | "agent" }>,
  agents: ReturnType<typeof useAgentList>,
): SurfaceLabel {
  if (surface.kind === "routines") return { label: "Routines", icon: <CalendarClockIcon /> };
  if (surface.kind === "launcher") return { label: "New tab", icon: <PlusIcon /> };
  const agent = agents.find((item) => item.threadId === surface.agent.threadId) ?? surface.agent;
  return { label: agent.title, icon: <MessageCircleIcon />, live: isAgentExecuting(agent) };
}

const workId = (surface: Surface) =>
  surface.kind === "work" || surface.kind === "coordinator" ? surface.workId : null;

/** A tab's label, icon and live mark, read from the store so only that tab renders when its subject changes. */
export function useSurfaceLabel(surface: Surface): SurfaceLabel {
  const browsers = useSharedBrowsers();
  const browserState = useSharedBrowserState();
  const work = useWork(workId(surface));
  const taskTitle = useStoreSelector((state) =>
    surface.kind === "work"
      ? state.meta?.workSummary?.items.find(
          (item) => item.id === surface.workId || item.workIds.includes(surface.workId),
        )?.title
      : undefined,
  );
  const agents = useAgentList();
  const projects = useDiscoveryProjects();
  const tab = useDesktopTab(surface.kind === "browser" ? surface.tabId : "");
  const { prefs } = usePreferences();
  switch (surface.kind) {
    case "browser": {
      const shared = browserState.tabs.find((tab) => browsers?.key(tab) === surface.tabId);
      if (shared)
        return {
          label: browserTitle(shared),
          icon: <GlobeIcon />,
          live: shared.navStatus._tag === "Loading",
          title: browserAddress(shared),
          badge: shared.threadId === browsers?.threadId ? undefined : "Specialist",
        };
      return browserLabel(surface, tab, projects, prefs.nickname.trim() || "Tot");
    }
    case "project":
    case "file":
      return projectLabel(surface, projects);
    case "work":
    case "coordinator":
      return workLabel(surface, work, taskTitle);
    default:
      return otherLabel(surface, agents);
  }
}
