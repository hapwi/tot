import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Agent } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "@/components/chat/timeline";
import { ThreadConversationProvider, useDirectChat } from "@/components/chat/chat-context";
import { SurfaceHeader } from "@/components/workbench/surface-header";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/components/provider-icon";
import { useWorkSummary } from "@/components/work-summary";
import { taskReference } from "@/lib/task-presentation";
import { ThreadReply } from "@/components/thread-reply";

export function NativeAgentThread({ agent, environmentId, onBack, embedded }: {
  agent: Agent; environmentId: string; onBack?: () => void; embedded?: boolean;
}) {
  const main = useDirectChat();
  const active = useSurfaceActive();
  const session = useMemo(() => nativeThreadSessions.get(environmentId, agent.threadId), [environmentId, agent.threadId]);
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const [error, setError] = useState<string | null>(null);
  const jump = useRef<((animated?: boolean) => void) | null>(null);
  const tasks = useWorkSummary();
  const task = tasks.find(item => item.threads.some(thread => thread.threadId === agent.threadId &&
    (!thread.environmentId || thread.environmentId === environmentId)));
  const title = task?.current ?? task?.title ?? state.projection?.thread.title ?? agent.title;
  useEffect(() => {
    if (!active) return;
    const release = nativeThreadSessions.retain(environmentId, agent.threadId);
    session.thread.start();
    const stop = watchForeground({ window, document }, session.thread.resume, session.thread.offline);
    return () => { stop(); release(); };
  }, [session, environmentId, agent.threadId, active]);
  return <ThreadConversationProvider session={session}>
    <section aria-label={`Conversation: ${title}`} data-work-area-ready={Boolean(state.projection)}
      className="relative flex min-h-0 flex-1 flex-col">
      <SurfaceHeader title={title} actions={!embedded && onBack && <Button variant="ghost" size="xs" onClick={onBack}>Back to Tot</Button>} />
      {(error || state.error) && <Alert variant="destructive" className="mx-auto my-2 w-[calc(100%-2rem)] max-w-3xl">
        <AlertDescription>{error ?? state.error} <Button variant="ghost" size="xs"
          onClick={() => { setError(null); session.thread.resume(); }}>Reconnect</Button></AlertDescription>
      </Alert>}
      <DirectTimeline composerInset={0} scrollToEndRef={jump} onError={setError} />
      <div className="mx-auto flex min-h-9 w-full max-w-3xl shrink-0 items-center gap-2 border-t border-border/50 px-5 text-xs text-muted-foreground">
        <ProviderIcon driverKind={agent.driverKind} className="size-3.5" />
        <span className="truncate">{agent.model || agent.providerInstanceId}</span>
        <span className="truncate">{agent.projectTitle}</span>
      </div>
      <ThreadReply main={main} agent={{ ...agent, environmentId, title }} reference={task ? taskReference(task) : null} />
    </section>
  </ThreadConversationProvider>;
}
