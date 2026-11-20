import { useEffect, useState } from "react";
import { CircleDotIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { usePreferences } from "@/components/preferences";
import { workerActivity } from "@/lib/chat/worker-activity";
import { useDirectChatState } from "./chat-context";

export function WorkerActivity() {
  const state = useDirectChatState();
  const activity = workerActivity(state);
  const { animate } = usePreferences();
  // Reopening a saved thread catches up in the background; as T3 delays its sync status, a quick
  // catch-up never flashes a line. A slow one still says it is syncing.
  const syncing = Boolean(activity) && state.status !== "live";
  const [held, setHeld] = useState(true);
  useEffect(() => {
    if (!syncing) return setHeld(true);
    const timer = setTimeout(() => setHeld(false), 800);
    return () => clearTimeout(timer);
  }, [syncing]);
  if (!activity || (syncing && held)) return null;
  return (
    <div className="tot-thread-content-lane shrink-0 py-3" data-worker-activity>
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-2 text-xs text-muted-foreground"
      >
        {activity.spinning && animate ? (
          <Spinner aria-hidden="true" role="presentation" className="size-3.5 shrink-0" />
        ) : (
          <CircleDotIcon aria-hidden="true" className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{activity.label}</span>
      </div>
    </div>
  );
}
