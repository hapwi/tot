export type ThreadWindowOptions = {
  itemId?: string;
  textOffset?: number;
  recent?: boolean;
  messagesOnly?: boolean;
  workerProgress?: boolean;
  workerMessages?: boolean;
  workerDetail?: boolean;
  projectConversation?: boolean;
  beforePosition?: number;
  beforeItemId?: string;
  afterPosition?: number;
};
import type { T3ToolInput, T3ToolOutput } from "./shared/t3-contracts.ts";
// T3's supported activity positions are contiguous zero-based visible-item indexes
// (ProjectionStore.getTimelinePage). Use those cursors, never private storage.
const PAGE_SIZE = 50;
const base = { view: "activity" as const, limit: PAGE_SIZE, runLimit: 50, maxCharsPerItem: 10000 };

export async function readThreadWindow(
  t3: {
    connection(): { owner?: string } | null | undefined;
    call(name: "t3_thread_read", input: T3ToolInput<"t3_thread_read">): Promise<T3ToolOutput<"t3_thread_read">>;
  },
  threadId: string,
  options: ThreadWindowOptions = {},
): Promise<T3ToolOutput<"t3_thread_read"> & { historyBefore?: number | null }> {
  const projectView = options.projectConversation && t3.connection()?.owner === "tot"
    ? { view: "project-conversation" as const } : {};
  if (options.itemId)
    return t3.call("t3_thread_read", {
      ...base,
      ...projectView,
      ...(options.workerDetail ? { view: "worker-progress" as const, limit: 1, runLimit: 1, workerDetail: true as const } : {}),
      threadId,
      itemId: options.itemId,
      textOffset: options.textOffset ?? 0,
    });
  // Tot's bundled runtime can read the tail and preceding message pages in one
  // snapshot. External environments retain their original forward-cursor contract.
  if (t3.connection()?.owner === "tot" &&
      (options.recent || options.beforePosition !== undefined || options.workerProgress || options.workerMessages)) {
    if (options.beforePosition !== undefined && (!Number.isSafeInteger(options.beforePosition) || options.beforePosition < 0))
      throw new Error("Invalid thread position.");
    const data = await t3.call("t3_thread_read", {
      ...base, threadId,
      ...(options.workerMessages || options.workerProgress ? { runLimit: 1 } : {}),
      ...(options.workerMessages && options.beforePosition === undefined ? { limit: 8 } : {}),
      ...(options.recent || options.beforePosition !== undefined ? { recent: true } : {}),
      ...(options.afterPosition === undefined ? {} : { afterPosition: options.afterPosition }),
      ...(options.workerMessages ? { view: "worker-messages" } :
        options.workerProgress ? { view: "worker-progress" } : options.messagesOnly ? { view: "messages" } : {}),
      ...projectView,
      ...(options.projectConversation && options.beforeItemId
        ? { beforeItemId: options.beforeItemId } : {}),
      ...(options.beforePosition === undefined ? {} : { beforePosition: options.beforePosition }),
    });
    return { ...data, historyBefore: data.hasMore ? data.items[0]?.position ?? null : null };
  }
  let start;
  if (options.recent) {
    const metadata = await t3.call("t3_thread_read", {
      ...base,
      threadId,
      limit: 1,
      maxCharsPerItem: 1,
    });
    const count = metadata.thread.itemCount;
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("The host could not determine the length of this conversation.");
    start = Math.max(0, count - PAGE_SIZE);
  } else if (options.beforePosition !== undefined) {
    if (!Number.isSafeInteger(options.beforePosition) || options.beforePosition < 0)
      throw new Error("Invalid thread position.");
    start = Math.max(0, options.beforePosition - PAGE_SIZE);
  }
  const afterPosition =
    start === undefined ? options.afterPosition : start > 0 ? start - 1 : undefined;
  const data = await t3.call("t3_thread_read", {
    ...base,
    threadId,
    ...(afterPosition === undefined ? {} : { afterPosition }),
  });
  if (options.beforePosition !== undefined)
    data.items = data.items.filter(
      (item: { position: number }) => item.position < options.beforePosition!,
    );
  const first = data.items[0]?.position;
  return { ...data, historyBefore: typeof first === "number" && first > 0 ? first : null };
}
