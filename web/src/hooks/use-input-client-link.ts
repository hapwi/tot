import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ChatSession, MessageCommand } from "@/lib/chat/session";
import { linkNativeInput } from "@/lib/native-input-link";
import { messageClientToken, totClientToken } from "@/lib/work-area-client";
import { post } from "@/lib/api";

/** Input provenance belongs to the conversation, including sends outside its main composer. */
export function useInputClientLink(session: ChatSession) {
  const prepared = useRef(new WeakSet<MessageCommand>());
  const accepted = useSyncExternalStore(
    session.subscribe,
    () => session.getState().accepted?.messageId ?? null,
    () => null,
  );
  useEffect(
    () =>
      session.prepareInput(async (command) => {
        // Establish the requesting browser before the native turn can invoke any tools.
        // Local staging has already released the composer; this belongs to its own receipt.
        const failure = await linkNativeInput(
          {
            id: command.messageId,
            threadId: session.thread.threadId,
            environmentId: session.environmentId,
          },
          { post, clientToken: messageClientToken },
        );
        // Chat remains usable if work-area registration is temporarily unavailable.
        // The accepted-message fallback below retries only the link, never the message.
        if (!failure) prepared.current.add(command);
      }),
    [session],
  );
  // Cleanup stops retries and clears the one outstanding association timer.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    if (!accepted) return;
    const command = session.getState().accepted;
    if (command?.messageId === accepted && prepared.current.has(command)) return;
    let disposed = false,
      retries = 0;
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
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [accepted, session]);
}
