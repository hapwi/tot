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
import { importFramedDraft } from "@/lib/chat/draft";
import { ChatSession, type ChatSessionState } from "@/lib/chat/session";
import { SharedBrowserProvider } from "@/components/workbench/shared-browser-context";
import { watchForeground } from "@/lib/chat/foreground";
import { useInputClientLink } from "@/hooks/use-input-client-link";
import { getJson } from "@/lib/api";

const Context = createContext<ChatSession | null>(null);
export const useDirectChat = () => useContext(Context);

/** A selected native project conversation shares the normal timeline, not a second reader UI. */
export function ThreadConversationProvider({
  session,
  children,
}: {
  session: ChatSession;
  children: ReactNode;
}) {
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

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
      new ChatRpc({ origin: location.origin, environmentId }),
      localStorage,
      async (item) => {
        const query = new URLSearchParams({
          id: item.recipient.id,
          messageId: item.command.messageId,
          threadId,
          environmentId,
        });
        const receipt = await getJson<{ accepted: boolean }>(
          `/api/act-as/delivery?${query}`,
          { signal: AbortSignal.timeout(5000) },
        );
        return receipt.accepted === true;
      },
    );
  }, [environmentId, threadId]);
  useInputClientLink(session);
  const lifecycle = useRef(0);
  useEffect(() => {
    const generation = ++lifecycle.current;
    session.thread.start();
    const stopForeground = watchForeground(
      { window, document },
      session.thread.resume,
      session.thread.offline,
    );
    const nativeReady = () => {
      if (!document.hidden) void session.thread.resume();
    };
    window.addEventListener("tot-native-ready", nativeReady);
    return () => {
      stopForeground();
      window.removeEventListener("tot-native-ready", nativeReady);
      session.thread.stop();
      queueMicrotask(() => {
        if (generation === lifecycle.current) session.close();
      });
    };
  }, [session]);
  return (
    <Context.Provider value={session}>
      <SharedBrowserProvider session={session}>{children}</SharedBrowserProvider>
    </Context.Provider>
  );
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
  return useDirectChatSelector((state) => state);
}

const subscribeNothing = () => () => {};

/** Keep message controls subscribed to the facts they use, rather than every streamed token. */
export function useSessionSelector<T>(
  session: ChatSession | null,
  selector: (state: ChatSessionState | null) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{
    state: ChatSessionState | null;
    selector: typeof selector;
    value: T;
  } | null>(null);
  const snapshot = () => {
    const state = session ? session.getState() : null;
    const prior = cache.current;
    if (prior && prior.state === state && prior.selector === selector) return prior.value;
    const value = selector(state);
    const kept = prior && isEqual(prior.value, value) ? prior.value : value;
    cache.current = { state, selector, value: kept };
    return kept;
  };
  return useSyncExternalStore(session?.subscribe ?? subscribeNothing, snapshot, snapshot);
}

/** Keep message controls subscribed to the facts they use, rather than every streamed token. */
export function useDirectChatSelector<T>(
  selector: (state: ChatSessionState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const session = useDirectChat();
  if (!session) throw new Error("Tot's direct conversation is unavailable.");
  return useSessionSelector(session, (state) => selector(state!), isEqual);
}
