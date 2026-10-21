import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStoreSelector } from "@/state/selectors";
import { ChatRpc } from "@/lib/chat/rpc";
import { machineStorageKey } from "@/lib/machines";
import { importFramedDraft } from "@/lib/chat/draft";
import { ChatSession } from "@/lib/chat/session";

const Context = createContext<ChatSession | null>(null);
export const useDirectChat = () => useContext(Context);
const directChatPreview =
  import.meta.env.DEV && new URLSearchParams(location.search).get("chat-client") === "tot";
export const directChatDevelopment = () => directChatPreview;

function ConnectedChat({
  environmentId,
  threadId,
  children,
}: {
  environmentId: string;
  threadId: string;
  children: ReactNode;
}) {
  const session = useMemo(() => {
    importFramedDraft(localStorage, environmentId, threadId);
    return new ChatSession(
      environmentId,
      threadId,
      new ChatRpc({ origin: location.origin }),
      localStorage,
    );
  }, [environmentId, threadId]);
  const lifecycle = useRef(0);
  useEffect(() => {
    const generation = ++lifecycle.current;
    const release = session.thread.subscribe(() => {
      if (session.thread.getState().status === "live")
        window.dispatchEvent(new Event("tot-native-client-ready"));
    });
    session.thread.start();
    return () => {
      release();
      session.thread.stop();
      queueMicrotask(() => {
        if (generation === lifecycle.current) session.close();
      });
    };
  }, [session]);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export function DirectChatProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const session = useStoreSelector((state) => state.meta?.coordinator?.session);
  return enabled && session?.environmentId && session.threadId ? (
    <ConnectedChat
      key={`${session.environmentId}:${session.threadId}`}
      environmentId={session.environmentId}
      threadId={session.threadId}
    >
      {children}
    </ConnectedChat>
  ) : (
    children
  );
}

export function useDirectChatState() {
  const session = useDirectChat();
  if (!session) throw new Error("Tot's direct conversation is unavailable.");
  return useSyncExternalStore(session.subscribe, session.getState, session.getState);
}
