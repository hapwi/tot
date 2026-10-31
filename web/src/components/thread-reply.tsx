import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Agent, TaskReference } from "@/lib/api";
import type { ChatSession } from "@/lib/chat/session";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { threadReplyCommand } from "@/lib/thread-reply";
import { useDurableDraft } from "@/components/composer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ArrowUpIcon, CheckIcon, XIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { REPLY_EVENT, asReplyRecord, replyExcerpt, replyContextForProvider, withReplyLink } from "@/lib/chat/reply-context";
import { machineStorageKey } from "@/lib/machines";

const noSubscription = () => () => {};
export function ThreadReply({ main, agent, reference }: {
  main: ChatSession | null; agent: Agent; reference?: TaskReference | null;
}) {
  const state = useSyncExternalStore(main?.subscribe ?? noSubscription, () => main?.getState() ?? null, () => null);
  const key = `tot:thread-reply:${JSON.stringify([main?.environmentId, main?.thread.threadId, agent.environmentId, agent.threadId])}`;
  const { draft, update, flushDraft } = useDurableDraft(key);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const replyKey = machineStorageKey(`${key}:quote`);
  const [reply, setReply] = useState<ReturnType<typeof asReplyRecord>>(() => {
    try { return asReplyRecord(JSON.parse(localStorage.getItem(replyKey) ?? "null")); } catch { return null; }
  });
  const latest = useRef({ draft, reply });
  latest.current = { draft, reply };
  useEffect(() => {
    if (reply) localStorage.setItem(replyKey, JSON.stringify(reply));
    else localStorage.removeItem(replyKey);
  }, [reply, replyKey]);
  const input = useRef<HTMLTextAreaElement>(null), sending = useRef(false);
  const sentMessage = useRef<string | null>(null);
  const ready = Boolean(main && state?.status === "live" && state.projection && !state.pending && !busy);
  useEffect(() => {
    if (state?.accepted?.messageId === sentMessage.current && sentMessage.current) {
      setError(null); setSent(true);
    }
  }, [state?.accepted?.messageId]);
  useEffect(() => {
    const receive = (event: Event) => {
      const record = asReplyRecord((event as CustomEvent).detail);
      if (record?.payload.threadId === agent.threadId && record.payload.environmentId === agent.environmentId) {
        latest.current.reply = record;
        setReply(record);
        input.current?.focus();
      }
    };
    window.addEventListener(REPLY_EVENT, receive);
    return () => window.removeEventListener(REPLY_EVENT, receive);
  }, [agent.threadId, agent.environmentId]);
  async function send() {
    if (!ready || !main || !state?.projection || !draft.trim() || sending.current) return;
    sending.current = true; setBusy(true); setError(null); setSent(false);
    const text = draft, quote = reply;
    let staged = false;
    try {
      const command = threadReplyCommand({ environmentId: main.environmentId, projection: state.projection },
        agent, withReplyLink(text, quote ? [quote] : []), reference);
      sentMessage.current = command.messageId;
      if (quote) command.context = { version: 1, records: [replyContextForProvider(quote)] };
      await main.send(command, { text, photoIds: [], taskId: reference?.taskId }, {
        onStaged: () => { staged = true; latest.current = { draft: "", reply: null }; flushDraft(); update(""); setReply(null); },
      });
      setSent(true);
    } catch (reason) {
      if (staged && !(reason instanceof ChatAcceptanceUnknown) && !main.getState().pending) {
        const current = latest.current;
        update(current.draft.trim() ? `${text}\n\n${current.draft}` : text);
        if (!current.reply) setReply(quote);
      }
      setError(reason instanceof Error ? reason.message : "The follow-up could not be sent.");
    } finally { sending.current = false; setBusy(false); }
  }
  return <form aria-label="Reply through Tot" className="mx-auto w-full max-w-3xl shrink-0 px-5 pt-2 pb-4"
    onSubmit={event => { event.preventDefault(); void send(); }}>
    {reply && <div className="mb-2 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{replyExcerpt(reply)}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Remove reply" onClick={() => { latest.current.reply = null; setReply(null); }}><XIcon /></Button>
    </div>}
    <div className="flex items-end gap-2 rounded-2xl border border-border bg-(--message-surface) p-2">
      <Textarea ref={input} value={draft} rows={1} aria-label="Follow-up for Tot"
        placeholder="Ask Tot about this thread…"
        className="max-h-40 min-h-10 flex-1 resize-none border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0"
        onBlur={flushDraft} onChange={event => { latest.current.draft = event.target.value; update(event.target.value); setSent(false); }}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); void send();
        } }} />
      <Button type="submit" size="icon-sm" className="mb-1 shrink-0 rounded-full"
        disabled={!ready || !draft.trim()} aria-label="Send through Tot"
        title={ready ? "Send through Tot" : "Wait for Tot to reconnect or confirm its previous message"}>
        {busy ? <Spinner /> : sent ? <CheckIcon /> : <ArrowUpIcon />}
      </Button>
    </div>
    {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
    {state?.pending?.phase === "unconfirmed" && <Button type="button" variant="ghost" size="xs"
      onClick={() => void main?.reconcile().catch(reason => setError(String(reason)))}>Check delivery</Button>}
  </form>;
}
