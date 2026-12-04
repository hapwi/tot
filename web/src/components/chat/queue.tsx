import { useState } from "react";
import { ChevronUpIcon, XIcon } from "@/components/icons";
import { activeChatRun } from "@/lib/chat/session";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import type { ChatCommand } from "../../../../src/chat/contracts";
import { taskMessage, attachTaskReferences } from "@/lib/task-context";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useDirectChat, useDirectChatState } from "./chat-context";

export function QueueControls({ onError }: { onError: (message: string) => void }) {
  const session = useDirectChat()!;
  const state = useDirectChatState();
  const [waiting, setWaiting] = useState<Record<string, true | string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const runs =
    state.projection?.runs
      .filter((run) => run.status === "queued")
      .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal)) ?? [];
  const active = activeChatRun(state.projection);
  async function dispatch(key: string, command: ChatCommand) {
    if (waiting[key]) return;
    setWaiting((previous) => ({ ...previous, [key]: true }));
    try {
      await session.thread.dispatch(command);
      setWaiting((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      setEditing(null);
    } catch (error) {
      if (error instanceof ChatAcceptanceUnknown)
        setWaiting((previous) => ({
          ...previous,
          [key]: "Acceptance unconfirmed; waiting for Tot.",
        }));
      else
        setWaiting((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      onError(error instanceof Error ? error.message : "The queue change was not confirmed.");
    }
  }
  if (!runs.length) return null;
  const base = () => ({ commandId: crypto.randomUUID(), threadId: session.thread.threadId });
  return (
    <section
      aria-label="Queued messages"
      className="tot-card mb-2 max-h-56 space-y-2 overflow-y-auto p-3 text-xs shadow-(--tot-shadow-popover)"
    >
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">{runs.length} queued</span>
        {!active && runs.some((run) => run.queueHeld) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!!waiting.resume || state.status !== "live"}
            onClick={() => void dispatch("resume", { ...base(), type: "queue.resume" })}
          >
            Resume queue
          </Button>
        )}
      </div>
      {runs.map((run, index) => {
        const message = state.projection?.messages.find(
          (message) => message.id === run.userMessageId,
        );
        const disabled = !!waiting[run.id] || state.status !== "live";
        return (
          <div key={run.id} className="space-y-1 border-t pt-2" aria-busy={waiting[run.id] === true}>
            {editing === run.id ? (
              <>
                <Textarea
                  aria-label="Edit queued message"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  maxLength={30000}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || !text.trim()}
                  onClick={() =>
                    void dispatch(run.id, {
                      ...base(),
                      type: "queued-run.edit",
                      runId: run.id,
                      text: attachTaskReferences(text, taskMessage(message?.text ?? "").references),
                    })
                  }
                >
                  Save
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                  Cancel edit
                </Button>
              </>
            ) : (
              <p className="line-clamp-2">
                {taskMessage(message?.text ?? "Queued message").text || "Attachments"}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1">
              {active && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void dispatch(run.id, {
                      ...base(),
                      type: "queued-message.promote-to-steer",
                      queuedRunId: run.id,
                      targetRunId: active.id,
                    })
                  }
                >
                  Steer now
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled || !message}
                onClick={() => {
                  setEditing(run.id);
                  setText(taskMessage(message?.text ?? "").text);
                }}
              >
                Edit
              </Button>
              {index > 0 && (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Move earlier"
                  disabled={disabled}
                  onClick={() =>
                    void dispatch(run.id, {
                      ...base(),
                      type: "queued-run.reorder",
                      runId: run.id,
                      beforeRunId: runs[index - 1].id,
                    })
                  }
                >
                  <ChevronUpIcon />
                </Button>
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Cancel queued message"
                disabled={disabled}
                onClick={() =>
                  void dispatch(run.id, { ...base(), type: "queued-run.cancel", runId: run.id })
                }
              >
                <XIcon />
              </Button>
              {typeof waiting[run.id] === "string" && (
                <span role="status" className="text-muted-foreground">
                  {waiting[run.id]}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
