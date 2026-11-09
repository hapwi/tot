import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";

type Resource = ChatMethods["assets.createUrl"]["input"]["resource"];

/** Resolve on the owning Tot host with the same signed media-file resource as its backend. */
export function chatMediaResource(source: string, threadId: string): Resource | null {
  if (!source || !threadId || /^https?:\/\//i.test(source) || source.startsWith("//")) return null;
  let path = source;
  if (source.startsWith("file:")) {
    try {
      const url = new URL(source);
      if (url.host && url.host !== "localhost") return null;
      path = decodeURIComponent(url.pathname);
    } catch { return null; }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) return null;
  if (!path.trim() || /[\x00-\x1f]/.test(path)) return null;
  return { _tag: "media-file", threadId, path };
}
