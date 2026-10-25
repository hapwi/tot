export type WorkerUpdate = { title: string; failed: boolean; body: string };

/** Collapse generated proof packaging without dropping files, captions or linked PRs. */
export function workerFiles(messageId: string, text: string, files: readonly { name: string; sizeBytes: number }[]): string | null {
  if (!/^tot-proof:[a-f0-9]{40}$/.test(messageId) || !/^\*\*Proof\*\* · [^\n]+\n/.test(text) || !files.length) return null;
  const listing = new Set(files.map((file) => `- ${file.name} (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB)`));
  return text.split("\n").slice(1).filter((line) => !listing.has(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Only Tot's signed, server-created fact messages receive compact report presentation. */
export function workerUpdate(messageId: string, text: string): WorkerUpdate | null {
  if (!/^tot-fact:[a-f0-9]{40}$/.test(messageId)) return null;
  const match = /^\*\*(?:Sol's update|Worker update)\*\* · Run (completed|failed)(?: · ([^\n]+))?\n\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const failed = match[1] === "failed";
  const subject = match[2]?.trim();
  // Remove the generated attribution, retaining any truncation or scan limitations beside it.
  const body = match[3]!.replace(/_Reported by the worker\.\s*([^\n]*?)_\s*$/, (_, notes: string) =>
    notes ? `_${notes}_` : "",
  ).trim();
  return { title: subject || (failed ? "Worker problem" : "Worker result"), failed, body };
}
