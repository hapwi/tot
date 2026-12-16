import { useState } from "react";
import { ChevronUpIcon, XIcon } from "@/components/icons";
import { activeChatRun } from "@/lib/chat/session";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import type { ChatCommand } from "../../../../src/chat/contracts";
import { taskMessage, attachTaskReferences } from "@/lib/task-context";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useDirectChat, useDirectChatSelector } from "./chat-context";
import { arrayElementsEqual } from "@/state/share";

const NO_QUEUED = {
  status: "connecting" as const,
  activeId: null as string | null,
  entries: [] as const,
};

export function QueueControls({ onError }: { onError: (message: string) => void }) {
  const session = useDirectChat()!;
  const { status, activeId, entries } = useDirectChatSelector(
    (state) => {
      const projection = state.projection;
      const runs = projection?.runs
        .filter((run) => run.status === "queued")
        .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
      if (!runs?.length) return NO_QUEUED;
      return {
        status: state.status,
        activeId: activeChatRun(projection ?? null)?.id ?? null,
        entries: runs.map((run) => ({
          run,
          message: projection!.messages.find((message) => message.id === run.userMessageId),
        })),
      };
    },
    (a, b) =>
      a === b ||
      (a.status === b.status &&
        a.activeId === b.activeId &&
        a.entries.length === b.entries.length &&
        arrayElementsEqual(
          a.entries.map((entry) => entry.run),
          b.entries.map((entry) => entry.run),
        ) &&
        arrayElementsEqual(
          a.entries.map((entry) => entry.message),
          b.entries.map((entry) => entry.message),
        )),
  );
  const [waiting, setWaiting] = useState<Record<string, true | string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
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
  if (!entries.length) return null;
  const base = () => ({ commandId: crypto.randomUUID(), threadId: session.thread.threadId });
  return (
    <section
      aria-label="Queued messages"
      className="tot-card mb-2 max-h-56 space-y-2 overflow-y-auto p-3 text-xs shadow-(--tot-shadow-popover)"
    >
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">{entries.length} queued</span>
        {!activeId && entries.some(({ run }) => run.queueHeld) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!!waiting.resume || status !== "live"}
            onClick={() => void dispatch("resume", { ...base(), type: "queue.resume" })}
          >
            Resume queue
          </Button>
        )}
      </div>
      {entries.map(({ run, message }, index) => {
        const disabled = !!waiting[run.id] || status !== "live";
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
              {activeId && (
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
                      targetRunId: activeId,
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
                      beforeRunId: entries[index - 1]!.run.id,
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
