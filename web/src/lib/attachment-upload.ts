// T3 Code attachmentUploadQueue.uploadBytes, adapted to Tot's same-origin MCP
// proxy (MIT, 13aa882c22d584de5388dfce3b3ca413387ba059). See vendor/t3/LICENSE.
import type { Photo } from "./api";
import { machineRequest } from "./machines.ts";

export function uploadAttachment(
  file: File,
  onProgress: (progress: number) => void,
): { done: Promise<Photo>; abort: () => void } {
  const target = machineRequest("/api/photos");
  const transfer = uploadBytes(file, onProgress, target);
  return {
    ...transfer,
    done: transfer.done.then((xhr) => {
      try {
        return JSON.parse(xhr.responseText) as Photo;
      } catch {
        throw new Error(
          "The upload returned an unreadable response. Your original is kept; retry.",
        );
      }
    }),
  };
}

export function uploadBytes(
  file: File,
  onProgress: (progress: number) => void,
  target: { url: string; headers: Record<string, string>; signal: AbortSignal },
): { done: Promise<XMLHttpRequest>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  let lastStep = -1;
  const done = new Promise<XMLHttpRequest>((resolve, reject) => {
    xhr.open("POST", target.url, true);
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    target.signal.throwIfAborted();
    const cancel = () => xhr.abort();
    target.signal.addEventListener("abort", cancel, { once: true });
    xhr.addEventListener("loadend", () => target.signal.removeEventListener("abort", cancel), {
      once: true,
    });
    xhr.timeout = 5 * 60_000;
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-tot-request", "1");
    xhr.setRequestHeader("x-tot-file-name", encodeURIComponent(file.name));
    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const progress = event.loaded / event.total;
      const step = Math.floor(progress * 20);
      if (step !== lastStep) {
        lastStep = step;
        onProgress(progress);
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr);
      else {
        let detail: string | undefined;
        try {
          detail = JSON.parse(xhr.responseText).error;
        } catch {
          /* Non-JSON upload failures use the status below. */
        }
        reject(
          new Error(detail ?? `Upload rejected (${xhr.status}). Your original is kept; retry.`),
        );
      }
    });
    xhr.addEventListener("error", () =>
      reject(new Error("Photo upload lost its connection. Your original is kept; retry.")),
    );
    xhr.addEventListener("timeout", () =>
      reject(new Error("Photo upload timed out. Your original is kept; retry.")),
    );
    xhr.addEventListener("abort", () => reject(new Error("Photo upload cancelled.")));
    xhr.send(file);
  });
  return { done, abort: () => xhr.abort() };
}
