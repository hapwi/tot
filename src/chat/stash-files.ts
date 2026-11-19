import type { T3ChatCoordinator } from "./coordinator.ts";
import type { Store } from "../store.ts";
import type { PromptStash } from "../prompt-stash.ts";
import { isRecord } from "../shared/json.ts";
import { pendingPhotos, uploadPhoto } from "../photos.ts";

/** Translate between Tot's pending uploads and the exact environment-bound files in a shared draft. */
export async function stashFile(
  chat: T3ChatCoordinator,
  store: Store,
  stash: PromptStash,
  input: Record<string, unknown>,
) {
  const session = chat.session(),
    runtime = chat.rpc.runtime();
  if (!session || !chat.active() || runtime.environmentId !== session.environmentId)
    throw new Error("Reconnect to the original conversation to use its files.");
  const current = () => {
    const latest = chat.session();
    if (
      !latest ||
      !chat.active() ||
      latest.id !== session.id ||
      latest.epoch !== session.epoch ||
      latest.threadId !== session.threadId ||
      chat.rpc.runtime().endpoint !== runtime.endpoint ||
      chat.rpc.runtime().environmentId !== runtime.environmentId
    )
      throw new Error("The conversation changed. Reopen the saved prompt.");
  };
  if (input.action === "save") {
    const owned = () => pendingPhotos(store, [input.photoId], chat.worker, session.id)[0];
    const photo = owned();
    if (photo.providerSessionId !== session.id || photo.type !== "file")
      throw new Error("Choose a file from this draft.");
    const upload = await chat.rpc.upload(
      photo,
      JSON.stringify([session.environmentId, session.id]),
    );
    current();
    owned();
    return {
      id: photo.id,
      name: photo.name,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
      attachmentId: upload.id,
      environmentId: session.environmentId,
    };
  }
  if (input.action !== "restore") throw new Error("Unknown saved file action.");
  const entry = stash.read(null).entries?.find((item) => item.id === input.promptId);
  const file: unknown = Array.isArray(entry?.files)
    ? entry.files.find((item: unknown) => isRecord(item) && item.id === input.fileId)
    : null;
  if (
    !isRecord(file) ||
    file.environmentId !== session.environmentId ||
    typeof file.attachmentId !== "string" ||
    typeof file.name !== "string" ||
    typeof file.mimeType !== "string" ||
    typeof file.sizeBytes !== "number" ||
    file.sizeBytes <= 0 ||
    file.sizeBytes > 50 * 1024 * 1024
  )
    throw new Error("This saved file needs to be reattached in its original conversation.");
  const asset = await chat.rpc.request("assets.createUrl", {
    resource: {
      _tag: "attachment",
      attachmentId: file.attachmentId,
      fileName: file.name,
      mimeType: file.mimeType,
      disposition: "inline",
    },
  });
  const url = new URL(asset.relativeUrl, runtime.endpoint);
  if (!asset.relativeUrl.startsWith("/api/assets/") || url.origin !== runtime.endpoint)
    throw new Error("The saved attachment address changed.");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) throw new Error("This saved file is unavailable.");
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > file.sizeBytes) {
      await reader.cancel();
      throw new Error("The saved file size changed.");
    }
    chunks.push(part.value);
  }
  if (size !== file.sizeBytes) throw new Error("The saved file is incomplete.");
  current();
  return uploadPhoto(
    chat.worker,
    store,
    store.directory,
    file.mimeType,
    file.name,
    Buffer.concat(chunks),
    session.id,
  );
}
