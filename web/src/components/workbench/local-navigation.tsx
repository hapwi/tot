import { useContext, type ReactNode } from "react";
import { LocalNavigationContext } from "@/lib/local-navigation";

/** A canonical T3 thread link. Plain clicks open the thread in Tot; modified clicks keep the native link. */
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
        if (
          navigation &&
          event.button === 0 &&
          !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        ) {
          event.preventDefault();
          navigation.thread(threadId);
        }
      }}
    >
      {children}
    </a>
  );
}
