import { useEffect, useState } from "react";
import { workerActivity } from "@/lib/chat/worker-activity";
import { useDirectChatState } from "./chat-context";

export function WorkerActivity() {
  const state = useDirectChatState();
  const activity = workerActivity(state);
  // Reopening a saved thread catches up in the background; as T3 delays its sync status, a quick
  // catch-up never flashes a line. A slow one still says it is syncing.
  const syncing = Boolean(activity) && state.status !== "live";
  const [held, setHeld] = useState(true);
  useEffect(() => {
    if (!syncing) return setHeld(true);
    const timer = setTimeout(() => setHeld(false), 800);
    return () => clearTimeout(timer);
  }, [syncing]);
  if (
    !activity ||
    (syncing && held) ||
    ["Working…", "Queued", "Waiting for input"].includes(activity.label)
  )
    return null;
  return (
    <span role="status" data-worker-activity title={activity.label} className="min-w-0 truncate">
      <span>{activity.label}</span>
    </span>
  );
}
