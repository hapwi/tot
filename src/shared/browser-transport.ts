/** Bounded newline JSON transport for desktop automation; page pixels never cross it. */
export async function readBrowserLines(
  body: ReadableStream<Uint8Array>,
  onLine: (value: Record<string, unknown>) => void | Promise<void>,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      if (pending.length > 32 * 1024 * 1024) throw new Error("Browser message exceeds its limit.");
      let end;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (!line) continue;
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("Invalid browser message.");
        await onLine(parsed);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export type DesktopBrowserKey = { threadId: string; tabId: string };
export const desktopBrowserKey = ({ threadId, tabId }: DesktopBrowserKey) =>
  JSON.stringify([threadId, tabId]);
