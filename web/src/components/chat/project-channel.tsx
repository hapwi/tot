import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type PersonaSummary, refreshPersonas } from "@/lib/act-as";
import { post } from "@/lib/api";
import { nativeThreadSessions } from "@/lib/native-thread-sessions";
import { totClientToken } from "@/lib/work-area-client";
import { useConnected, useStoreSelector } from "@/state/selectors";
import { ThreadConversationProvider } from "./chat-context";
import { watchForeground } from "@/lib/chat/foreground";
import { DirectTimeline } from "./timeline";
import type { TimelineEcho } from "@/lib/chat/timeline-order";
import { UserMessageRow } from "./user-message";

type Receipt = {
  id: string;
  text: string;
  submittedAt?: string;
  accepted?: true;
  threadId?: string;
};

function readReceipt(key: string): Receipt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return typeof value?.id === "string" && typeof value.text === "string" ? value : null;
  } catch {
    return null;
  }
}

function messageEcho(receipt: Receipt, phase: TimelineEcho["phase"]): TimelineEcho {
  return {
    command: { messageId: receipt.id, text: receipt.text, attachments: [] },
    phase,
    submittedAt: receipt.submittedAt,
  };
}

function History({
  environment,
  id,
  outgoing,
  active,
  onObserved,
  onError,
}: {
  environment: string;
  id: string;
  outgoing: readonly TimelineEcho[];
  active: boolean;
  onObserved: (ids: ReadonlySet<string>) => void;
  onError: (message: string) => void;
}) {
  const session = useMemo(() => nativeThreadSessions.get(environment, id, false), [environment, id]);
  const scroll = useRef<((animated?: boolean) => void) | null>(null);
  const latest = outgoing.at(-1);
  const submitting = latest?.phase === "sending" ? latest.command.messageId : null;
  useEffect(() => {
    if (submitting) scroll.current?.(false);
  }, [submitting]);
  useEffect(() => nativeThreadSessions.retain(environment, id, false), [environment, id]);
  useEffect(() => {
    if (!active) return;
    const release = nativeThreadSessions.retain(environment, id);
    const stop = watchForeground(
      { window, document },
      session.thread.resume,
      session.thread.offline,
    );
    return () => {
      stop();
      release();
    };
  }, [session, environment, id, active]);
  useEffect(() => {
    if (!outgoing.length) return;
    const observe = () => {
      const ids = new Set(
        session
          .getState()
          .projection?.visibleTurnItems.flatMap(({ item }) =>
            item.type === "user_message" ? [item.messageId] : [],
          ),
      );
      if (outgoing.some((entry) => ids.has(entry.command.messageId))) onObserved(ids);
    };
    observe();
    return session.subscribe(observe);
  }, [session, outgoing, onObserved]);
  return (
    <ThreadConversationProvider session={session}>
      <DirectTimeline
        surface="work-area"
        openAtLatest
        outgoing={outgoing}
        composerInset={0}
        scrollToEndRef={scroll}
        onError={onError}
      />
    </ThreadConversationProvider>
  );
}

export function ProjectChannel({
  bot,
  environment,
  active = true,
}: {
  bot: PersonaSummary;
  environment: string;
  active?: boolean;
}) {
  const key = JSON.stringify(["project-channel", environment, bot.id]);
  const receiptKey = key + ":receipt";
  const [outgoing, setOutgoing] = useState(() => {
    const receipt = readReceipt(receiptKey);
    return receipt ? [messageEcho(receipt, receipt.accepted ? "accepted" : "unconfirmed")] : [];
  });
  const [acceptedThread, setAcceptedThread] = useState(() => readReceipt(receiptKey)?.threadId);
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key) ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(() => {
    const receipt = readReceipt(receiptKey);
    return receipt && !receipt.accepted && draft.trim() === receipt.text
      ? "Delivery unconfirmed. Retry this message."
      : "";
  });
  const pending = useRef(false);
  const connected = useConnected();
  const paused = useStoreSelector((s) => s.meta?.coordinator?.backend === "paused");
  const edit = useCallback(
    (text: string) => {
      setDraft(text);
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    },
    [key],
  );
  const observed = useCallback(
    (ids: ReadonlySet<string>) => {
      setOutgoing((entries) => entries.filter((entry) => !ids.has(entry.command.messageId)));
      const receipt = readReceipt(receiptKey);
      if (!receipt || !ids.has(receipt.id)) return;
      sessionStorage.removeItem(receiptKey);
      if (!receipt.accepted && sessionStorage.getItem(key)?.trim() === receipt.text) edit("");
      setError("");
    },
    [edit, key, receiptKey],
  );
  const setPhase = (receipt: Receipt, phase: TimelineEcho["phase"]) => {
    setOutgoing((entries) =>
      entries.map((entry) =>
        entry.command.messageId === receipt.id ? messageEcho(receipt, phase) : entry,
      ),
    );
  };
  async function send() {
    const text = draft.trim();
    if (!connected || paused || !text || pending.current) return;
    pending.current = true;
    setSending(true);
    setError("");
    const previous = readReceipt(receiptKey);
    const retry = previous?.text === text && !previous.accepted ? previous : null;
    const receipt: Receipt = {
      id: retry?.id ?? crypto.randomUUID(),
      text,
      submittedAt: retry?.submittedAt ?? new Date().toISOString(),
    };
    let staged = false;
    try {
      sessionStorage.setItem(receiptKey, JSON.stringify(receipt));
      staged = true;
      setOutgoing((entries) => [
        ...entries.filter((entry) => entry.phase === "accepted"),
        messageEcho(receipt, "sending"),
      ]);
      const result = await post<{ delivered: boolean; threadId?: string }>(
        "/api/project-chat/message",
        {
          id: bot.id,
          text,
          messageId: receipt.id,
          clientToken: await totClientToken(),
        },
        AbortSignal.timeout(30000),
      );
      if (!result.delivered) throw new Error("Delivery unconfirmed. Retry this message.");
      if (readReceipt(receiptKey)?.id === receipt.id) {
        sessionStorage.setItem(
          receiptKey,
          JSON.stringify({ ...receipt, accepted: true, threadId: result.threadId }),
        );
        setPhase(receipt, "accepted");
        if (sessionStorage.getItem(key)?.trim() === text) edit("");
      }
      if (!bot.threadId && result.threadId) setAcceptedThread(result.threadId);
      void refreshPersonas();
    } catch (err) {
      if (!staged || readReceipt(receiptKey)?.id === receipt.id) {
        setPhase(receipt, "unconfirmed");
        setError(err instanceof Error ? err.message : "Delivery unconfirmed. Retry this message.");
      }
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  const threadId = bot.threadId ?? acceptedThread;
  return (
    <section
      aria-label={bot.name + " channel"}
      className="flex min-h-0 flex-1 flex-col pt-[calc(3.25rem+var(--tot-safe-top))]"
    >
      <h2 className="border-b border-border px-4 py-2 text-ui font-medium">{bot.name}</h2>
      {threadId ? (
        <History
          environment={environment}
          id={threadId}
          outgoing={outgoing}
          active={active}
          onObserved={observed}
          onError={setError}
        />
      ) : outgoing.length ? (
        <div className="min-h-0 flex-1 overflow-y-auto pt-6" aria-label="Conversation">
          {outgoing.map(({ command, submittedAt }) => (
            <div key={command.messageId} className="tot-thread-content-lane">
              <UserMessageRow
                messageId={command.messageId}
                text={command.text}
                attachments={[]}
                submittedAt={submittedAt}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="flex-1 p-4 text-ui text-muted-foreground">
          Start a conversation with {bot.name}.
        </p>
      )}
      <form
        className="m-3 mt-auto flex items-end gap-2 tot-card p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Textarea
          aria-label={"Message " + bot.name}
          placeholder={"Message " + bot.name}
          value={draft}
          maxLength={20000}
          readOnly={sending}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          className="min-h-10 flex-1 resize-none border-0 bg-transparent shadow-none"
        />
        <Button
          type="submit"
          disabled={!connected || paused || !draft.trim() || sending}
          aria-busy={sending}
        >
          Send
        </Button>
      </form>
      {error && (
        <p role="alert" className="px-4 pb-2 text-ui text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
