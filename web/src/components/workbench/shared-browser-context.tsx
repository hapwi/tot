import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { desktopBridge } from "@/lib/workbench-bridge";
import type { ChatSession } from "@/lib/chat/session";
import { SharedBrowsers, EMPTY_BROWSERS } from "@/lib/browser/store";

const Context = createContext<SharedBrowsers | null>(null);
export const useSharedBrowsers = () => useContext(Context);
const noop = () => () => {};
export function useSharedBrowserState() {
  const browser = useSharedBrowsers();
  return useSyncExternalStore(
    browser?.subscribe ?? noop,
    browser?.getState ?? (() => EMPTY_BROWSERS),
    () => EMPTY_BROWSERS,
  );
}
export function SharedBrowserProvider({
  session,
  children,
}: {
  session: ChatSession;
  children: ReactNode;
}) {
  const browsers = useMemo(
    () =>
      desktopBridge()
        ? null
        : new SharedBrowsers(session.environmentId, session.thread.threadId, session.thread.rpc),
    [session],
  );
  useEffect(() => {
    if (!browsers) return;
    const sync = () =>
      browsers.allowThreads(
        (session.getState().projection?.subagents ?? []).flatMap((child) =>
          child.childThreadId ? [child.childThreadId] : [],
        ),
      );
    sync();
    browsers.start();
    const release = session.subscribe(sync);
    return () => {
      release();
      browsers.stop();
    };
  }, [session, browsers]);
  return <Context.Provider value={browsers}>{children}</Context.Provider>;
}
