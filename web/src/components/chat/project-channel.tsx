import { useEffect, useMemo, useRef, useState } from "react";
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

function History({
  environment,
  id,
  onError,
}: {
  environment: string;
  id: string;
  onError: (message: string) => void;
}) {
  const session = useMemo(() => nativeThreadSessions.get(environment, id), [environment, id]);
  const scroll = useRef<((animated?: boolean) => void) | null>(null);
  useEffect(() => {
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
  }, [session, environment, id]);
  return (
    <ThreadConversationProvider session={session}>
      <DirectTimeline
        surface="work-area"
        openAtLatest
        composerInset={0}
        scrollToEndRef={scroll}
        onError={onError}
      />
    </ThreadConversationProvider>
  );
}

export function ProjectChannel({ bot, environment }: { bot: PersonaSummary; environment: string }) {
  const key = JSON.stringify(["project-channel", environment, bot.id]);
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key) ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const connected = useConnected();
  const paused = useStoreSelector((s) => s.meta?.coordinator?.backend === "paused");
  const edit = (text: string) => {
    setDraft(text);
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  };
  async function send() {
    const text = draft.trim();
    if (!connected || paused || !text || pending.current) return;
    pending.current = true;
    setSending(true);
    setError("");
    try {
      const receiptKey = key + ":receipt";
      const previous = JSON.parse(sessionStorage.getItem(receiptKey) ?? "null");
      const messageId = previous?.text === text ? previous.id : crypto.randomUUID();
      sessionStorage.setItem(receiptKey, JSON.stringify({ id: messageId, text }));
      const result = await post<{ delivered: boolean }>(
        "/api/project-chat/message",
        {
          id: bot.id,
          text,
          messageId,
          clientToken: await totClientToken(),
        },
        AbortSignal.timeout(30000),
      );
      if (!result.delivered) throw new Error("Delivery unconfirmed. Retry this message.");
      if (sessionStorage.getItem(key)?.trim() === text) edit("");
      sessionStorage.removeItem(receiptKey);
      void refreshPersonas();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Message delivery failed.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  return (
    <section
      aria-label={bot.name + " channel"}
      className="flex min-h-0 flex-1 flex-col pt-[calc(3.25rem+var(--tot-safe-top))]"
    >
      <h2 className="border-b border-border px-4 py-2 text-ui font-medium">{bot.name}</h2>
      {bot.threadId ? (
        <History environment={environment} id={bot.threadId} onError={setError} />
      ) : (
        <p className="flex-1 p-4 text-ui text-muted-foreground">
          Start a conversation with {bot.name}.
        </p>
      )}
      <form
        className="m-3 mt-auto flex items-end gap-2 rounded-xl border border-border bg-card p-2"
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
        <Button type="submit" disabled={!connected || paused || !draft.trim() || sending}>
          {sending ? "Sending…" : "Send"}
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
