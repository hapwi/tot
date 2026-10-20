import { useState, type ReactNode } from "react";
import {
  CalendarClockIcon,
  FileTextIcon,
  FlagIcon,
  GlobeIcon,
  PlusIcon,
  ListChecksIcon,
  MessageCircleIcon,
} from "lucide-react";

import { hasLiveExecution, isAgentExecuting } from "../../../../src/work-execution";
import type { Surface } from "@/lib/workbench";
import { isScratch } from "@/lib/scratch-project";
import { useAgentList, useDiscoveryProjects, useWork, useStoreSelector } from "@/state/selectors";
import { useDesktopTab } from "@/state/desktop-store";
import { usePreferences } from "@/components/preferences";
import { ProjectFavicon } from "@/components/agent-task";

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
      className="size-3.5 rounded-[3px] object-contain"
      onError={() => setFailed(src)}
    />
  );
}

/** A tab's label, icon and live mark, read from the store so only that tab renders when its subject changes. */
export function useSurfaceLabel(surface: Surface): SurfaceLabel {
  const work = useWork(
    surface.kind === "work" || surface.kind === "coordinator" ? surface.workId : null,
  );
  const task = useStoreSelector((state) =>
    surface.kind === "work"
      ? state.meta?.workSummary?.items.find(
          (item) => item.id === surface.workId || item.workIds.includes(surface.workId),
        )
      : undefined,
  );
  const agents = useAgentList();
  const projects = useDiscoveryProjects();
  const tab = useDesktopTab(surface.kind === "browser" ? surface.tabId : "");
  const { prefs } = usePreferences();
  const name = prefs.nickname.trim() || "Tot";
  const projectFor = (id: string | null | undefined) => projects.find((item) => item.id === id);
  switch (surface.kind) {
    case "routines":
      return { label: "Routines", icon: <CalendarClockIcon /> };
    case "launcher":
      return { label: "New tab", icon: <PlusIcon /> };
    case "browser": {
      const project = projectFor(tab?.projectId ?? surface.projectId);
      const label = tab
        ? tab.title.trim() || hostOf(tab.url) || "New tab"
        : surface.pending
          ? "New tab"
          : "Closed tab";
      return {
        label,
        icon: <TabFavicon src={tab?.favicon} />,
        live: Boolean(tab?.loading),
        badge: project ? (isScratch(project) ? "Workspace" : project.title) : undefined,
        title:
          [tab?.origin === "tot" ? `Opened by ${name}` : null, tab?.url]
            .filter(Boolean)
            .join(" · ") || undefined,
      };
    }
    case "changelog":
      return {
        label: `${projects.find((p) => p.id === surface.projectId)?.title ?? "Project"} changelog`,
        icon: <FlagIcon />,
        live: false,
      };
    case "coordinator":
      return {
        label: "Tot activity",
        icon: <FlagIcon />,
        live: Boolean(work && hasLiveExecution(work)),
      };
    case "work":
      return {
        label: task?.title ?? (work ? work.request.split("\n")[0] : "Task"),
        icon: <ListChecksIcon />,
        live: Boolean(work && hasLiveExecution(work)),
      };
    case "agent": {
      const agent =
        agents.find((item) => item.threadId === surface.agent.threadId) ?? surface.agent;
      return { label: agent.title, icon: <MessageCircleIcon />, live: isAgentExecuting(agent) };
    }
    case "project": {
      const project = projectFor(surface.projectId);
      return {
        label: project?.title ?? "Project",
        icon: <ProjectFavicon project={project} className="size-3.5" />,
      };
    }
    case "file": {
      const project = projectFor(surface.projectId);
      return {
        label: baseName(surface.path),
        icon: <FileTextIcon />,
        badge: project?.title,
        title: `${project?.title ?? "Project"} · ${surface.path}`,
      };
    }
  }
}
