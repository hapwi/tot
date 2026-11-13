import type { Agent } from "./api";

/** A project tab shows one of these views of the same authorized project. */
export type ProjectView = "files" | "changes" | "changelog";

/**
 * Which workspace a project's files and changes come from. `checkout` is the registered project
 * root. `thread` is a T3 worker's worktree, resolved by the service; the client never sends a path.
 */
export type ChangeTarget = { kind: "checkout" } | { kind: "thread"; threadId: string };
export const targetId = (target: ChangeTarget) =>
  target.kind === "checkout" ? "checkout" : `thread:${target.threadId}`;
export const workspaceQuery = (projectId: string, target: ChangeTarget) =>
  new URLSearchParams({ projectId, target: targetId(target) }).toString();

export type ChangeScope = "branch" | "working-tree";

export type Surface =
  | { id: `coordinator:${string}`; kind: "coordinator"; workId: string }
  | { id: "routines"; kind: "routines" }
  | { id: "launcher"; kind: "launcher" }
  /** `pending` is the new-tab page: no native tab exists until an address is opened; `projectId` is the project it will bind to. */
  | {
      id: `browser:${string}`;
      kind: "browser";
      tabId: string;
      pending: boolean;
      projectId: string | null;
    }
  | { id: `work:${string}`; kind: "work"; workId: string }
  | { id: `agent:${string}`; kind: "agent"; agent: Agent }
  | {
      id: `project:${string}`;
      kind: "project";
      projectId: string;
      view: ProjectView;
      path: string;
      file: string | null;
      target: ChangeTarget;
      scope: ChangeScope;
    }
  | {
      id: `file:${string}`;
      kind: "file";
      projectId: string;
      path: string;
      target: ChangeTarget;
      revealLine: number | null;
    };

export type SurfaceKind = Surface["kind"];
export type ProjectSurface = Extract<Surface, { kind: "project" }>;
export type FileSurface = Extract<Surface, { kind: "file" }>;
export type BrowserSurface = Extract<Surface, { kind: "browser" }>;

export type WorkbenchState = {
  open: boolean;
  activeId: Surface["id"] | null;
  surfaces: Surface[];
  /** Most recently active first, never persisted. The first few stay mounted (keep-alive). */
  recent: Surface["id"][];
  maximized: boolean;
  width: number;
};

export type WorkbenchAction =
  | { type: "open"; surface: Surface; primaryEnvironmentId?: string }
  | { type: "register"; surface: Surface }
  | { type: "activate"; id: Surface["id"] }
  | {
      type: "navigate";
      id: Surface["id"];
      patch: Partial<Pick<ProjectSurface, "view" | "path" | "file" | "target" | "scope">>;
    }
  | { type: "close"; id: Surface["id"] }
  /** Swaps one surface for another in place, keeping its tab position and active state. */
  | { type: "rebind"; id: Surface["id"]; surface: Surface }
  | { type: "hide" }
  | { type: "show" }
  | { type: "maximize"; value: boolean }
  | { type: "width"; value: number };

/** Bounds for the saved width; beside the conversation it shows at most `workbenchMaxWidth`. */
export const WIDTH = { min: 360, max: 4096, initial: 520 } as const;
// Follows T3 Code usePreviewPanelInlineSize: a share of the row, never squeezing the conversation.
const WIDTH_MAX_FRACTION = 0.7;
const CONVERSATION_MIN_WIDTH = 360;
/** The widest the work area may sit beside the conversation in a row this wide. */
export function workbenchMaxWidth(rowWidth: number) {
  return Math.max(
    WIDTH.min,
    Math.min(
      Math.floor(rowWidth * WIDTH_MAX_FRACTION),
      Math.floor(rowWidth) - CONVERSATION_MIN_WIDTH,
    ),
  );
}
export const MAX_TABS = 12;
/** The active surface plus this many recently active ones stay mounted, hidden. */
export const KEEP_ALIVE_EXTRA = 2;

export const CHECKOUT: ChangeTarget = { kind: "checkout" };
export const sameTarget = (a: ChangeTarget, b: ChangeTarget) =>
  a.kind === b.kind && (a.kind === "checkout" || a.threadId === (b as typeof a).threadId);
export const targetKey = (target: ChangeTarget) =>
  target.kind === "checkout" ? "root" : `thread:${target.threadId}`;

export const surfaces = {
  coordinator: (workId: string): Surface => ({
    id: `coordinator:${workId}`,
    kind: "coordinator",
    workId,
  }),
  routines: (): Surface => ({ id: "routines", kind: "routines" }),
  launcher: (): Surface => ({ id: "launcher", kind: "launcher" }),
  browser: (tabId: string, pending = false, projectId: string | null = null): Surface => ({
    id: `browser:${tabId}`,
    kind: "browser",
    tabId,
    pending,
    projectId,
  }),
  work: (workId: string): Surface => ({ id: `work:${workId}`, kind: "work", workId }),
  agent: (agent: Agent): Surface => ({
    id: `agent:${agent.environmentId ? `${agent.environmentId}:` : ""}${agent.threadId}`,
    kind: "agent",
    agent,
  }),
  project: (
    projectId: string,
    view: ProjectView = "files",
    path = "",
    file: string | null = null,
    target: ChangeTarget = CHECKOUT,
    scope: ChangeScope = "working-tree",
  ): Surface => ({
    id: `project:${projectId}`,
    kind: "project",
    projectId,
    view,
    path,
    file,
    target,
    scope,
  }),
  file: (
    projectId: string,
    path: string,
    target: ChangeTarget = CHECKOUT,
    revealLine: number | null = null,
  ): Surface => ({
    id: `file:${projectId}:${targetKey(target)}:${path}`,
    kind: "file",
    projectId,
    path,
    target,
    revealLine,
  }),
};

export const initialWorkbench: WorkbenchState = {
  open: false,
  activeId: null,
  surfaces: [],
  recent: [],
  maximized: false,
  width: WIDTH.initial,
};

const clampWidth = (value: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, value)));

// Re-opening an existing project tab keeps the user's place unless a new view was asked for.
function merge(existing: Surface | undefined, next: Surface): Surface {
  if (existing?.kind !== "project" || next.kind !== "project") return next;
  const moved =
    Boolean(next.path || next.file) ||
    !sameTarget(existing.target, next.target) ||
    next.scope !== existing.scope;
  return next.view === existing.view && !moved
    ? existing
    : {
        ...existing,
        view: next.view,
        ...(moved
          ? { path: next.path, file: next.file, target: next.target, scope: next.scope }
          : {}),
      };
}

const touch = (recent: Surface["id"][], id: Surface["id"], surfacesNow: Surface[]) =>
  [id, ...recent.filter((item) => item !== id)]
    .filter((item) => surfacesNow.some((surface) => surface.id === item))
    .slice(0, KEEP_ALIVE_EXTRA + 1);

export function workbenchReducer(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  switch (action.type) {
    case "register":
      return state.surfaces.some((item) => item.id === action.surface.id) ||
        state.surfaces.length >= MAX_TABS
        ? state
        : { ...state, surfaces: [...state.surfaces, action.surface] };
    case "open": {
      // Older primary-host rows omitted environmentId; normalize both paths before matching.
      const canonical = (surface: Surface): Surface =>
        surface.kind === "agent" && !surface.agent.environmentId && action.primaryEnvironmentId
          ? surfaces.agent({ ...surface.agent, environmentId: action.primaryEnvironmentId })
          : surface;
      const incoming = canonical(action.surface);
      const normalized = state.surfaces.map(canonical);
      let base = normalized.filter(
        (surface, i) => normalized.findIndex((other) => other.id === surface.id) === i,
      );
      const recent = state.recent.map((id) => {
        const old = state.surfaces.find((surface) => surface.id === id);
        return old ? canonical(old).id : id;
      });
      // The empty launcher is where the user picks something; picking replaces it.
      if (state.activeId === "launcher" && incoming.id !== "launcher")
        base = base.filter((item) => item.id !== "launcher");
      const index = base.findIndex((surface) => surface.id === incoming.id);
      const surface = merge(base[index], incoming);
      let list =
        index >= 0 ? base.map((item, i) => (i === index ? surface : item)) : [...base, surface];
      // The oldest inactive tab gives way; the one being opened always stays.
      while (list.length > MAX_TABS)
        list = list.filter((item, i) => i !== list.findIndex((other) => other.id !== surface.id));
      return {
        ...state,
        open: true,
        activeId: surface.id,
        surfaces: list,
        recent: touch(recent, surface.id, list),
      };
    }
    case "activate":
      return state.surfaces.some((surface) => surface.id === action.id)
        ? {
            ...state,
            open: true,
            activeId: action.id,
            recent: touch(state.recent, action.id, state.surfaces),
          }
        : state;
    case "navigate":
      return {
        ...state,
        surfaces: state.surfaces.map((surface) =>
          surface.id === action.id && surface.kind === "project"
            ? { ...surface, ...action.patch }
            : surface,
        ),
      };
    case "close": {
      const index = state.surfaces.findIndex((surface) => surface.id === action.id);
      if (index < 0) return state;
      const list = state.surfaces.filter((surface) => surface.id !== action.id);
      const recent = state.recent.filter((id) => id !== action.id);
      if (state.activeId !== action.id) return { ...state, surfaces: list, recent };
      const neighbour =
        recent.map((id) => list.find((surface) => surface.id === id)).find(Boolean) ??
        list[Math.min(index, list.length - 1)] ??
        null;
      return {
        ...state,
        surfaces: list,
        recent: neighbour ? touch(recent, neighbour.id, list) : [],
        activeId: neighbour?.id ?? null,
        open: Boolean(neighbour) && state.open,
        maximized: neighbour ? state.maximized : false,
      };
    }
    case "rebind": {
      const index = state.surfaces.findIndex((surface) => surface.id === action.id);
      if (index < 0) return state;
      const list = state.surfaces
        .filter((surface, i) => i === index || surface.id !== action.surface.id)
        .map((surface) => (surface.id === action.id ? action.surface : surface));
      const swap = (id: Surface["id"]) => (id === action.id ? action.surface.id : id);
      const recent = [...new Set(state.recent.map(swap))];
      return {
        ...state,
        surfaces: list,
        recent,
        activeId: state.activeId === null ? null : swap(state.activeId),
      };
    }
    case "hide":
      return { ...state, open: false };
    case "show":
      return state.activeId ? { ...state, open: true } : state;
    case "maximize":
      return { ...state, maximized: action.value };
    case "width":
      return { ...state, width: clampWidth(action.value) };
  }
}

export function activeSurface(state: WorkbenchState) {
  return state.surfaces.find((surface) => surface.id === state.activeId) ?? null;
}

/** The surfaces kept mounted: the active one and the most recently active others, in tab order. */
export function mountedSurfaces(state: WorkbenchState) {
  const keep = new Set([state.activeId, ...state.recent].slice(0, KEEP_ALIVE_EXTRA + 1));
  return state.surfaces.filter((surface) => keep.has(surface.id));
}

// Stored layout is parsed at the boundary; anything unrecognized is dropped rather than trusted.
const parseTarget = (value: unknown): ChangeTarget => {
  const item = value as Record<string, unknown> | null;
  return item && item.kind === "thread" && typeof item.threadId === "string" && item.threadId
    ? { kind: "thread", threadId: item.threadId }
    : CHECKOUT;
};

function parseSurface(value: unknown): Surface | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const text = (key: string) => (typeof item[key] === "string" ? (item[key] as string) : null);
  switch (item.kind) {
    case "coordinator":
      return text("workId") ? surfaces.coordinator(text("workId")!) : null;
    // Changelog tabs of earlier versions are now a view of the project tab.
    case "changelog":
      return text("projectId")
        ? surfaces.project(text("projectId")!, "changelog", "", null, parseTarget(item.target))
        : null;
    case "routines":
      return surfaces.routines();
    // The single Preview tab of earlier versions becomes the empty launcher.
    case "preview":
    case "launcher":
      return surfaces.launcher();
    case "browser":
      return text("tabId")
        ? surfaces.browser(text("tabId")!, Boolean(item.pending), text("projectId"))
        : null;
    case "work":
      return text("workId") ? surfaces.work(text("workId")!) : null;
    case "agent": {
      const agent = item.agent as Agent | undefined;
      return agent && typeof agent.threadId === "string" && typeof agent.title === "string"
        ? surfaces.agent(agent)
        : null;
    }
    case "project": {
      // A saved Notes view of earlier versions opens on Files.
      const view = ["files", "changes", "changelog"].includes(item.view as string)
        ? (item.view as ProjectView)
        : "files";
      const scope: ChangeScope = item.scope === "branch" ? "branch" : "working-tree";
      return text("projectId")
        ? surfaces.project(
            text("projectId")!,
            view,
            text("path") ?? "",
            text("file"),
            parseTarget(item.target),
            scope,
          )
        : null;
    }
    case "file": {
      const line =
        typeof item.revealLine === "number" && Number.isFinite(item.revealLine)
          ? item.revealLine
          : null;
      return text("projectId") && text("path")
        ? surfaces.file(text("projectId")!, text("path")!, parseTarget(item.target), line)
        : null;
    }
    default:
      return null;
  }
}

export function loadWorkbench(key: string): WorkbenchState {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved || typeof saved !== "object") return initialWorkbench;
    const parsed: Surface[] = Array.isArray(saved.surfaces)
      ? saved.surfaces
          .map(parseSurface)
          .filter((surface: Surface | null): surface is Surface => Boolean(surface))
      : [];
    // A saved layout may hold several old preview/launcher tabs; one launcher is enough.
    const list = parsed
      .filter((surface, index) => parsed.findIndex((other) => other.id === surface.id) === index)
      .slice(-MAX_TABS);
    const storedActive = Array.isArray(saved.surfaces)
      ? saved.surfaces.find((surface: { id?: unknown } | null) => surface?.id === saved.activeId)
      : null;
    const savedActive =
      saved.activeId === "preview"
        ? "launcher"
        : (parseSurface(storedActive)?.id ?? saved.activeId);
    const activeId = list.some((surface) => surface.id === savedActive)
      ? savedActive
      : (list.at(-1)?.id ?? null);
    return {
      open: Boolean(saved.open && activeId),
      activeId,
      surfaces: list,
      recent: activeId ? [activeId] : [],
      maximized: Boolean(saved.maximized && activeId),
      width: typeof saved.width === "number" ? clampWidth(saved.width) : WIDTH.initial,
    };
  } catch {
    return initialWorkbench;
  }
}

export function saveWorkbench(key: string, state: WorkbenchState) {
  localStorage.setItem(
    key,
    JSON.stringify({
      open: state.open,
      activeId: state.activeId,
      surfaces: state.surfaces,
      maximized: state.maximized,
      width: state.width,
    }),
  );
}

export type AddContext = {
  projectId?: string | null;
  workspace?: ChangeTarget;
  open: (surface: Surface) => void;
  newBrowser: (projectId: string | null) => void;
  /** The Tot desktop app's native preview is available. */
  desktop: boolean;
  connected: boolean;
  /** Why a project's tools cannot be offered right now, or null. */
  filesReason: string | null;
};

export type AddKey = "project" | "browser" | "routines";
export const mobileWorkbenchQuery = "(max-width: 767px), (pointer: coarse)";

/** UI placement only; saved browser tabs and routine data keep their own lifecycle. */
export function workAreaEntryVisible(kind: string, mobile: boolean) {
  // Phones hide the desktop-only browser; a narrow desktop window still has one.
  const desktop = typeof window !== "undefined" && Boolean(window.totDesktop);
  return kind !== "routines" && !(mobile && !desktop && kind === "browser");
}

export function visibleWorkbench(state: WorkbenchState, mobile: boolean): WorkbenchState {
  const list = state.surfaces.filter((surface) => workAreaEntryVisible(surface.kind, mobile));
  if (list.length === state.surfaces.length) return state;
  const activeId = list.some((surface) => surface.id === state.activeId)
    ? state.activeId
    : (list.at(-1)?.id ?? null);
  return {
    ...state,
    surfaces: list,
    activeId,
    open: state.open && activeId !== null,
    recent: state.recent.filter((id) => list.some((surface) => surface.id === id)),
  };
}

/** Browser is independent of projects; project tools keep their own picker. */
export const isDirectAdd = (key: AddKey) => key === "routines" || key === "browser";

export function runDirect(key: AddKey, context: AddContext) {
  if (key === "routines") context.open(surfaces.routines());
  if (key === "browser") context.newBrowser(null);
}
