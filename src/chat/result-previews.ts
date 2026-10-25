import type { T3 } from "../t3.ts";
import type { ResultPreview, ResultPreviewInput } from "../shared/result-preview.ts";
import { createHash } from "node:crypto";
import { projectFile, relativePath } from "../workbench.ts";
import type { Store } from "../store.ts";

export function resultPreviews(store: Store, environmentId: string | undefined) {
  return store
    .get("chat-result-previews", [])
    .filter((preview) => preview.environmentId === environmentId);
}

/** What a client may see of a registered preview: enough to show and open it, never its location. */
export function resultPreviewView(store: Store, environmentId: string | undefined) {
  return resultPreviews(store, environmentId)
    .slice(-50)
    .map(({ id, displayWorkId, workId, title }) => ({ id, displayWorkId, workId, title }));
}

export async function showResultPreview(
  store: Store,
  worker: T3,
  displayWorkId: string,
  input: ResultPreviewInput,
  assertCurrent = () => {},
) {
  const environmentId = worker.connection()?.environmentId;
  const accepted = store
    .get(`workers:${input.workId}`, [])
    .find(
      (item) =>
        item.environmentId === environmentId &&
        item.threadId === input.threadId &&
        item.runId === input.runId,
    );
  if (
    !accepted ||
    !environmentId ||
    store.get(`work-worker-environment:${input.workId}`) !== environmentId
  )
    throw new Error("Choose an exact accepted project worker result.");
  const path = relativePath(input.path);
  if (!/\.(md|markdown|mdown)$/i.test(path))
    throw new Error("Choose a Markdown document returned by this worker.");
  const page = await worker.call("t3_thread_read", {
    threadId: accepted.threadId,
    itemId: input.itemId,
    maxCharsPerItem: 12000,
    runLimit: 50,
  });
  const evidence = page.items?.find(
    (item) =>
      item.itemId === input.itemId &&
      item.runId === accepted.runId &&
      item.sourceThreadId === accepted.threadId &&
      item.visibility === "local" &&
      item.type === "assistant_message",
  );
  if (
    page.thread.projectId !== accepted.projectId ||
    !evidence?.text?.includes(path) ||
    evidence.textTruncated ||
    evidence.nextTextOffset != null
  )
    throw new Error("Read the complete worker result that names this review document first.");
  const preview: ResultPreview = {
    id: createHash("sha256")
      .update(JSON.stringify([environmentId, accepted.threadId, accepted.runId, path]))
      .digest("hex"),
    displayWorkId,
    workId: input.workId,
    environmentId,
    projectId: page.thread.projectId,
    threadId: accepted.threadId,
    runId: input.runId,
    itemId: evidence.itemId,
    path,
    title: String(input.title || path.split("/").at(-1)).slice(0, 160),
    createdAt: new Date().toISOString(),
  };
  await readResultPreview(store, worker, preview);
  assertCurrent();
  if (worker.connection()?.environmentId !== environmentId)
    throw new Error("The worker connection changed while preparing its preview.");
  store.set(
    "chat-result-previews",
    [
      ...store
        .get("chat-result-previews", [])
        .filter((item) => item.id !== preview.id || item.displayWorkId !== displayWorkId),
      preview,
    ].slice(-100),
  );
  return {
    displayed: true,
    id: preview.id,
    title: preview.title,
    destination: "Tot work area",
    workspace: "accepted worker",
  };
}

export async function readResultPreview(
  store: Store,
  worker: T3,
  idOrPreview: string | ResultPreview | null,
) {
  const preview =
    typeof idOrPreview === "string"
      ? resultPreviews(store, worker.connection()?.environmentId).find(
          (item: { id: string }) => item.id === idOrPreview,
        )
      : idOrPreview;
  const accepted =
    preview &&
    store
      .get(`workers:${preview.workId}`, [])
      .find(
        (item) =>
          item.threadId === preview.threadId && item.environmentId === preview.environmentId,
      );
  if (
    !preview ||
    !accepted ||
    preview.environmentId !== worker.connection()?.environmentId ||
    accepted.projectId !== preview.projectId
  )
    throw new Error(
      "This result preview is no longer available in the connected project environment.",
    );
  const document = await projectFile(store, preview.projectId, preview.path, {
    t3: worker,
    threadId: preview.threadId,
  });
  if (document.kind !== "text")
    throw new Error("The result document is no longer readable Markdown.");
  const workspaceKey = createHash("sha256").update(document.workspace.root).digest("hex");
  if (preview.workspaceKey && preview.workspaceKey !== workspaceKey)
    throw new Error(
      "The worker workspace changed. This preview cannot fall back to another checkout.",
    );
  preview.workspaceKey = workspaceKey;
  return {
    kind: "file",
    projectId: preview.projectId,
    path: preview.path,
    workspace: { kind: "thread", threadId: preview.threadId },
  };
}
