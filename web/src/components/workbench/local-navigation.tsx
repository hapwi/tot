import { createContext, useContext, type ReactNode } from "react";
import { resolveLocalThread } from "@/lib/work-area-client";

export const LocalNavigationContext = createContext<{
  thread: (id: string) => void;
  preview: (id: string) => Promise<void>;
  activity: (workId: string) => void;
  work: (workId: string) => void;
  refine: (workId: string, title: string) => void;
} | null>(null);
export function LocalThreadLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  const navigation = useContext(LocalNavigationContext);
  const threadId = href.slice("t3-thread://v1/".length);
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        navigation?.thread(threadId);
      }}
    >
      {children}
    </a>
  );
}
export { resolveLocalThread };
