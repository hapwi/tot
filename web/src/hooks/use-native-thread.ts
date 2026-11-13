import { useCallback } from "react";
import { useStoreSelector } from "@/state/selectors";
import type { Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { useDirectChat } from "@/components/chat/chat-context";

export function useNativeThreadEnvironment(agent?: Agent) {
  return useStoreSelector((state) => {
    const native = state.meta?.coordinator?.session;
    const environment = agent?.environmentId ?? state.meta?.connection?.environmentId;
    return agent &&
      native?.environmentId &&
      native.environmentId === environment &&
      native.threadId !== agent.threadId
      ? native.environmentId
      : null;
  });
}

export function useWarmThread() {
  const main = useDirectChat();
  const native = useStoreSelector((state) => state.meta?.coordinator?.session);
  const primary = useStoreSelector((state) => state.meta?.connection?.environmentId);
  return useCallback(
    (agent: Agent) => {
      const environment = agent.environmentId ?? primary;
      if (
        main &&
        native?.environmentId &&
        environment === native.environmentId &&
        agent.threadId !== native.threadId
      )
        nativeThreadSessions.warm(environment, agent.threadId);
    },
    [main, native?.environmentId, native?.threadId, primary],
  );
}
