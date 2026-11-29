import { useContext, type ReactNode } from "react";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { isComposerOverlay } from "@/lib/composer-overlay";
import { useMediaQuery } from "@/hooks/use-media-query";
import { mobileWorkbenchQuery } from "@/lib/workbench";

/** Ordinary web links stay in Tot; explicit modified clicks keep the browser's native behavior. */
export function LocalBrowserLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  const navigation = useContext(LocalNavigationContext);
  const mobile = useMediaQuery(mobileWorkbenchQuery);
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={(event) => {
        if (
          (!mobile || isComposerOverlay()) &&
          navigation?.browser &&
          /^https?:\/\//i.test(href) &&
          event.button === 0 &&
          !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        ) {
          event.preventDefault();
          void navigation.browser(href);
        }
      }}
    >
      {children}
    </a>
  );
}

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
