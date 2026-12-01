import type { Store } from "../store.ts";
import type { ChatProviderSession } from "../shared/settings.ts";
import { ownerRequestId } from "../request-owner.ts";

type Session = Pick<ChatProviderSession, "id" | "epoch" | "environmentId">;
export type NextFoundryAudit = { action: string; cursor: string; summary?: boolean; releaseTag?: string };
const key = (store: Store, session: Session, threadId: string, originId: string) =>
  "foundry-audit-continuation:" + JSON.stringify([session.id, session.epoch, session.environmentId,
    threadId, ownerRequestId(store, originId)]);

export function recordFoundryAuditPage(
  store: Store, session: Session, threadId: string, originId: string, next: NextFoundryAudit | null,
) {
  const id = key(store, session, threadId, originId);
  if (next) store.set(id, next);
  else store.delete(id);
}

export function pendingFoundryAudit(
  store: Store, session: Session, threadId: string, originId: string,
) {
  return store.get<NextFoundryAudit>(key(store, session, threadId, originId));
}
