import type { Store } from "../src/store.ts";
import type { Board } from "./workspace.ts";

const key = (board: Board) => "foundry-history-archive:" +
  JSON.stringify([board.environmentId, board.projectId, board.checkout, board.owner]);
type Record = { snapshot: string; revision: number; commit: string; archivedAt: string };

export function historyArchive(store: Store, board: Board) {
  const record = store.get<Record>(key(board));
  return record?.snapshot === board.head && record.revision === board.revision ? record : null;
}

export function archiveHistory(store: Store, board: Board, commit: string) {
  const record = historyArchive(store, board) ??
    { snapshot: board.head, revision: board.revision, commit, archivedAt: new Date().toISOString() };
  store.set(key(board), record);
}

export function unarchiveHistory(store: Store, board: Board) {
  store.delete(key(board));
}
