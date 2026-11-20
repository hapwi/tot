import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

const MiniChatContext = createContext<HTMLElement | null>(null);

export function MiniChatPortals({
  target,
  children,
}: {
  target: RefObject<HTMLDivElement | null> | null;
  children: ReactNode;
}) {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPanel(target?.current ?? null), [target]);
  return <MiniChatContext.Provider value={panel}>{children}</MiniChatContext.Provider>;
}

export const useMiniChatPortals = () => useContext(MiniChatContext);
