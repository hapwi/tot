import { useEffect, useSyncExternalStore } from "react";
import type { ChatSession } from "@/lib/chat/session";
import { linkNativeInput } from "@/lib/native-input-link";
import { totClientToken } from "@/lib/work-area-client";
import { post } from "@/lib/api";

/** Input provenance belongs to the conversation, including sends outside its main composer. */
export function useInputClientLink(session: ChatSession) {
  const accepted = useSyncExternalStore(session.subscribe,
    () => session.getState().accepted?.messageId ?? null, () => null);
  useEffect(() => {
    if (!accepted) return;
    let disposed = false, retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const associate = async () => {
      const failure = await linkNativeInput(
        { id: accepted, threadId: session.thread.threadId, environmentId: session.environmentId },
        { post, clientToken: totClientToken },
      );
      if (!disposed && failure && retries < 3)
        timer = setTimeout(() => void associate(), [1000, 3000, 10000][retries++]);
    };
    void associate();
    return () => { disposed = true; clearTimeout(timer); };
  }, [accepted, session]);
}
