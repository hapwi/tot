import type { Agent } from './api'

/** A project tab shows one of these views of the same authorized project. */
export type ProjectView = 'files' | 'changes' | 'notes'

export type Surface =
  | { id: 'overview'; kind: 'overview' }
  | { id: 'routines'; kind: 'routines' }
  | { id: 'preview'; kind: 'preview' }
  | { id: `work:${string}`; kind: 'work'; workId: string }
  | { id: `agent:${string}`; kind: 'agent'; agent: Agent }
  | { id: `project:${string}`; kind: 'project'; projectId: string; view: ProjectView; path: string; file: string | null }

export type SurfaceKind = Surface['kind']
export type ProjectSurface = Extract<Surface, { kind: 'project' }>

export type WorkbenchState = {
  open: boolean
  activeId: Surface['id'] | null
  surfaces: Surface[]
  maximized: boolean
  width: number
  /** The overview was opened by the idle timer rather than by the user. */
  auto: boolean
}

export type WorkbenchAction =
  | { type: 'open'; surface: Surface; auto?: boolean }
  | { type: 'activate'; id: Surface['id'] }
  | { type: 'navigate'; id: ProjectSurface['id']; patch: Partial<Pick<ProjectSurface, 'view' | 'path' | 'file'>> }
  | { type: 'close'; id: Surface['id'] }
  | { type: 'hide' }
  | { type: 'show' }
  | { type: 'maximize'; value: boolean }
  | { type: 'width'; value: number }

export const WIDTH = { min: 360, max: 960, initial: 520 } as const
const MAX_TABS = 8

export const surfaces = {
  overview: (): Surface => ({ id: 'overview', kind: 'overview' }),
  routines: (): Surface => ({ id: 'routines', kind: 'routines' }),
  preview: (): Surface => ({ id: 'preview', kind: 'preview' }),
  work: (workId: string): Surface => ({ id: `work:${workId}`, kind: 'work', workId }),
  agent: (agent: Agent): Surface => ({ id: `agent:${agent.threadId}`, kind: 'agent', agent }),
  project: (projectId: string, view: ProjectView = 'files', path = '', file: string | null = null): Surface =>
    ({ id: `project:${projectId}`, kind: 'project', projectId, view, path, file }),
}

export const initialWorkbench: WorkbenchState = { open: false, activeId: null, surfaces: [], maximized: false, width: WIDTH.initial, auto: false }

const clampWidth = (value: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, value)))

// Re-opening an existing project tab keeps the user's place unless a new view was asked for.
function merge(existing: Surface | undefined, next: Surface): Surface {
  if (existing?.kind !== 'project' || next.kind !== 'project') return next
  return next.view === existing.view && !next.path && !next.file ? existing : { ...existing, view: next.view, ...(next.path || next.file ? { path: next.path, file: next.file } : {}) }
}

export function workbenchReducer(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  switch (action.type) {
    case 'open': {
      const index = state.surfaces.findIndex(surface => surface.id === action.surface.id)
      const surface = merge(state.surfaces[index], action.surface)
      let list = index >= 0 ? state.surfaces.map((item, i) => i === index ? surface : item) : [...state.surfaces, surface]
      // The oldest inactive tab gives way; the one being opened always stays.
      while (list.length > MAX_TABS) list = list.filter((item, i) => i !== list.findIndex(other => other.id !== surface.id))
      return { ...state, open: true, activeId: surface.id, surfaces: list, auto: Boolean(action.auto) }
    }
    case 'activate':
      return state.surfaces.some(surface => surface.id === action.id) ? { ...state, open: true, activeId: action.id, auto: false } : state
    case 'navigate':
      return { ...state, surfaces: state.surfaces.map(surface => surface.id === action.id && surface.kind === 'project' ? { ...surface, ...action.patch } : surface) }
    case 'close': {
      const index = state.surfaces.findIndex(surface => surface.id === action.id)
      if (index < 0) return state
      const list = state.surfaces.filter(surface => surface.id !== action.id)
      if (state.activeId !== action.id) return { ...state, surfaces: list }
      const neighbour = list[Math.min(index, list.length - 1)] ?? null
      return { ...state, surfaces: list, activeId: neighbour?.id ?? null, open: Boolean(neighbour) && state.open, maximized: neighbour ? state.maximized : false }
    }
    case 'hide':
      return { ...state, open: false, auto: false }
    case 'show':
      return state.activeId ? { ...state, open: true } : state
    case 'maximize':
      return { ...state, maximized: action.value }
    case 'width':
      return { ...state, width: clampWidth(action.value) }
  }
}

export function activeSurface(state: WorkbenchState) {
  return state.surfaces.find(surface => surface.id === state.activeId) ?? null
}

// Stored layout is parsed at the boundary; anything unrecognized is dropped rather than trusted.
function parseSurface(value: unknown): Surface | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const text = (key: string) => typeof item[key] === 'string' ? item[key] as string : null
  switch (item.kind) {
    case 'overview': return surfaces.overview()
    case 'routines': return surfaces.routines()
    case 'preview': return surfaces.preview()
    case 'work': return text('workId') ? surfaces.work(text('workId')!) : null
    case 'agent': {
      const agent = item.agent as Agent | undefined
      return agent && typeof agent.threadId === 'string' && typeof agent.title === 'string' ? surfaces.agent(agent) : null
    }
    case 'project': {
      const view = ['files', 'changes', 'notes'].includes(item.view as string) ? item.view as ProjectView : 'files'
      return text('projectId') ? surfaces.project(text('projectId')!, view, text('path') ?? '', text('file')) : null
    }
    default: return null
  }
}

export function loadWorkbench(key: string): WorkbenchState {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!saved || typeof saved !== 'object') return initialWorkbench
    const list = Array.isArray(saved.surfaces) ? saved.surfaces.map(parseSurface).filter((surface: Surface | null): surface is Surface => Boolean(surface)).slice(-MAX_TABS) : []
    const activeId = list.some((surface: Surface) => surface.id === saved.activeId) ? saved.activeId : list.at(-1)?.id ?? null
    return {
      open: Boolean(saved.open && activeId),
      activeId,
      surfaces: list,
      maximized: Boolean(saved.maximized),
      width: typeof saved.width === 'number' ? clampWidth(saved.width) : WIDTH.initial,
      auto: false,
    }
  } catch { return initialWorkbench }
}

export function saveWorkbench(key: string, state: WorkbenchState) {
  // An idle-opened overview is not a choice the user made; it is not restored.
  const persisted = state.auto ? { ...state, open: false } : state
  localStorage.setItem(key, JSON.stringify({ open: persisted.open, activeId: persisted.activeId, surfaces: persisted.surfaces, maximized: persisted.maximized, width: persisted.width }))
}
