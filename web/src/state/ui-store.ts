import { useSyncExternalStore } from "react";

/**
 * Session-only interface state. It lives for the page's lifetime, so it survives components that
 * unmount (the agent bar hides at zero agents) and resets on reload. Nothing here is persisted.
 */
export type UiState = {
  /** The agent bar's open state. Only the user's own toggle changes it; data never does. */
  readonly agentBarOpen: boolean;
  /** The user's task list toggle; selecting a task also closes it. */
  readonly workSummaryOpen: boolean;
  /** Asks the questions panel to select and focus one pending question. */
  readonly focusQuestion: { readonly key: string; readonly nonce: number } | null;
  /** Counts requests to open the work area's "+" menu (the Mod+Shift+T shortcut). */
  readonly addMenuRequest: number;
};

let state: UiState = {
  agentBarOpen: false,
  workSummaryOpen: false,
  focusQuestion: null,
  addMenuRequest: 0,
};
const listeners = new Set<() => void>();

function set(patch: Partial<UiState>) {
  state = { ...state, ...patch };
  for (const listener of Array.from(listeners)) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const uiState = () => state;

/** The user's toggle: click, or Enter/Space on the header button. */
export const toggleAgentBar = () => set({ agentBarOpen: !state.agentBarOpen });
export const toggleWorkSummary = () => set({ workSummaryOpen: !state.workSummaryOpen });
export const setWorkSummaryOpen = (open: boolean) => {
  if (state.workSummaryOpen !== open) set({ workSummaryOpen: open });
};
export const closeWorkSummary = () => setWorkSummaryOpen(false);

export const requestQuestionFocus = (key: string) =>
  set({ focusQuestion: { key, nonce: (state.focusQuestion?.nonce ?? 0) + 1 } });

export const requestAddMenu = () => set({ addMenuRequest: state.addMenuRequest + 1 });

export function useUiState<T>(selector: (state: UiState) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(state),
  );
}
