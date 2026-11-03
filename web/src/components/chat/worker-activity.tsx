import { CircleDotIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { usePreferences } from "@/components/preferences";
import { workerActivity } from "@/lib/chat/worker-activity";
import { useDirectChatState } from "./chat-context";

export function WorkerActivity() {
  const activity = workerActivity(useDirectChatState());
  const { animate } = usePreferences();
  if (!activity) return null;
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
        <span className="min-w-0 truncate" title={activity.label}>
          {activity.label}
        </span>
      </div>
    </div>
  );
}
