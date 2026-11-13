// Adapted from T3 Code TimelineUserMessageRow/FoldedMessageHeader (MIT), 80a2351fcb90.
// Copyright (c) 2026 T3 Tools Inc. See ../../lib/chat/LICENSE.t3.
import { useContext, useState, type ReactNode } from "react";
import { ChevronDownIcon, MessagesSquareIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/copy-button";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { agentMessageSummary } from "@/lib/chat/agent-message";
import { useStoreSelector } from "@/state/selectors";
import { usePreferences } from "@/components/preferences";
import { cn } from "@/lib/utils";

export function AgentMessageRow({
  text,
  senderThreadId,
  environmentId,
  children,
}: {
  text: string;
  senderThreadId?: string | null;
  environmentId?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const navigation = useContext(LocalNavigationContext);
  const { prefs } = usePreferences();
  const sender = useStoreSelector((state) => {
    if (!senderThreadId) return "Agent";
    if (
      senderThreadId === state.meta?.coordinator?.session?.threadId &&
      environmentId === state.meta.coordinator.session.environmentId
    )
      return prefs.nickname.trim() || "Tot";
    return (
      [...(state.agents?.agents ?? []), ...(state.agents?.paused ?? [])].find(
        (agent) => agent.threadId === senderThreadId && agent.environmentId === environmentId,
      )?.title || "Agent"
    );
  });
  return (
    <div className="flex min-w-0 flex-col items-end pt-3" data-user-message-attribution="agent">
      <div
        className={cn(
          "min-w-0 max-w-[min(85%,40rem)] rounded-2xl bg-(--message-surface)",
          open && "w-full",
        )}
      >
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={`${sender}: ${agentMessageSummary(text)}`}
          className="flex w-full min-w-0 items-center gap-2 rounded-2xl px-3 py-2 text-left text-xs outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="max-w-[35%] shrink-0 truncate font-medium" title={sender}>
            {sender}
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {agentMessageSummary(text)}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
        {open && (
          <div className="max-h-96 overflow-auto px-3 pb-3">
            <Markdown text={text} resultCards />
            {children}
            <div className="mt-2 flex items-center gap-2">
              <CopyButton text={text} />
              {senderThreadId && navigation && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => navigation.thread(senderThreadId, environmentId)}
                >
                  Open conversation
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
