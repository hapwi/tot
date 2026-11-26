import { useState, type ReactNode } from "react";
import {
  CalendarClockIcon,
  FileTextIcon,
  FlagIcon,
  GlobeIcon,
  PlusIcon,
  ListChecksIcon,
  MessageCircleIcon,
  SmartphoneIcon,
} from "@/components/icons";

import { hasLiveExecution, isAgentExecuting } from "../../../../src/work-execution";
import type { Surface } from "@/lib/workbench";
import type { Project } from "@/lib/api";
import { isScratch } from "@/lib/scratch-project";
import { useAgentList, useDiscoveryProjects, useWork } from "@/state/selectors";
import { useDesktopTab } from "@/state/desktop-store";
import { useBrowserAgent } from "./browser-agent";
import { ProjectFavicon } from "@/components/agent-task";
import { useSharedBrowsers, useSharedBrowserState } from "./shared-browser-context";
import { browserTitle, browserAddress } from "@/lib/browser/types";

export type SurfaceLabel = {
  label: string;
  icon: ReactNode;
  live?: boolean;
  /** A small muted mark after the label, such as the project a browser tab belongs to. */
  badge?: string;
  agent?: { name: string; controlling: boolean };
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
  owner: ReturnType<typeof useBrowserAgent>,
): SurfaceLabel {
  const project = projects.find((item) => item.id === (tab?.projectId ?? surface.projectId));
  const held = tab?.controlledBy === "tot";
  const agent =
    !tab?.privateLogin && (tab?.controlledBy || tab?.origin === "tot")
      ? { name: tab?.controlledBy === "you" ? "You" : owner.badge, controlling: held }
      : undefined;
  const projectBadge = project && (isScratch(project) ? "Workspace" : project.title);
  return {
    label: tab ? tab.title.trim() || hostOf(tab.url) || "New tab" : "New tab",
    icon: <TabFavicon src={tab?.favicon} />,
    live: Boolean(tab?.loading),
    agent,
    badge: tab?.privateLogin ? "Private" : agent ? undefined : projectBadge,
    title:
      [
        tab?.controlledBy === "you" ? `You have control · Hand back to ${owner.name}`
          : held ? `Controlled by ${owner.name}${owner.role === owner.name || owner.role === "Tot" ? "" : ` (${owner.role})`}`
          : tab?.origin === "tot" ? `Opened by ${owner.name}` : null,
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
): SurfaceLabel {
  const live = Boolean(work && hasLiveExecution(work));
  if (surface.kind === "coordinator") return { label: "Tot activity", icon: <FlagIcon />, live };
  return {
    label: work ? work.request.split("\n")[0] : "Work",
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
  const agents = useAgentList();
  const projects = useDiscoveryProjects();
  const tab = useDesktopTab(surface.kind === "browser" ? surface.tabId : "");
  const owner = useBrowserAgent(tab?.agentThreadId);
  switch (surface.kind) {
    case "simulator":
      return { label: "Simulator", icon: <SmartphoneIcon /> };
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
      return browserLabel(surface, tab, projects, owner);
    }
    case "project":
    case "file":
      return projectLabel(surface, projects);
    case "work":
    case "coordinator":
      return workLabel(surface, work);
    default:
      return otherLabel(surface, agents);
  }
}
