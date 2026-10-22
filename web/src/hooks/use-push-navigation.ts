import { useEffect, useRef } from "react";

export function usePushNavigation(
  ready: boolean,
  environmentId: string | undefined,
  instanceId: string | undefined,
  openThread: (id: string, environmentId?: string) => void,
  onError: (message: string) => void,
  connectedEnvironments?: readonly string[],
) {
  const initial = useRef<string | null>(location.href);
  useEffect(() => {
    if (!ready) return;
    function navigate(value: string) {
      const url = new URL(value, location.origin);
      if (url.origin !== location.origin || url.pathname !== "/") return;
      const threadId = url.searchParams.get("pushThread");
      if (!threadId) return;
      if (
        (url.searchParams.get("pushEnvironment") !== environmentId &&
          !connectedEnvironments?.includes(url.searchParams.get("pushEnvironment") ?? "")) ||
        url.searchParams.get("pushInstance") !== instanceId
      ) {
        onError(
          "This notification belongs to a different Tot host or T3 connection. Select its host before opening the work.",
        );
        return;
      }
      openThread(threadId, url.searchParams.get("pushEnvironment") ?? undefined);
    }
    if (initial.current) {
      navigate(initial.current);
      initial.current = null;
    }
    function message(event: MessageEvent) {
      if (event.data?.type === "tot-push-open" && typeof event.data.url === "string")
        navigate(event.data.url);
    }
    navigator.serviceWorker?.addEventListener("message", message);
    return () => navigator.serviceWorker?.removeEventListener("message", message);
  }, [ready, environmentId, instanceId, openThread, onError, connectedEnvironments]);
}
