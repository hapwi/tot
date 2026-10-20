// T3 Code attachmentUploadQueue.uploadBytes, adapted to Tot's same-origin MCP
// proxy (MIT, 13aa882c22d584de5388dfce3b3ca413387ba059). See vendor/t3/LICENSE.
import type { Photo } from "./api";
import { machineRequest } from "./machines";

export function uploadAttachment(
  file: File,
  onProgress: (progress: number) => void,
): { done: Promise<Photo>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  let lastStep = -1;
  const done = new Promise<Photo>((resolve, reject) => {
    const target = machineRequest("/api/photos");
    xhr.open("POST", target.url, true);
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    target.signal.addEventListener("abort", () => xhr.abort(), { once: true });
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
      let data: Photo & { error?: string };
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        reject(
          new Error("The upload returned an unreadable response. Your original is kept; retry."),
        );
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else
        reject(
          new Error(data.error ?? `Upload rejected (${xhr.status}). Your original is kept; retry.`),
        );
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
