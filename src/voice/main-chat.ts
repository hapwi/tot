import type { T3ChatCoordinator } from "../chat/coordinator.ts";
import type { VoiceChat } from "./live-voice.ts";
import { speechUnits } from "./speakable.ts";

export function mainVoiceChat(chat: T3ChatCoordinator): VoiceChat | null {
  const session = chat.session();
  if (!chat.active() || !session?.threadId.startsWith("tot-chat:")) return null;
  const { id, epoch, environmentId, threadId } = session;
  const current = () => {
    const live = chat.session();
    return chat.active() && live?.id === id && live.epoch === epoch &&
      live.environmentId === environmentId && live.threadId === threadId;
  };
  const ours = (workId: string | null) => {
    const source = workId ? chat.store.get(`work-source:${workId}`) : null;
    return source?.sessionId === id && source.epoch === epoch &&
      source.environmentId === environmentId && source.threadId === threadId;
  };
  const finished = (messageId: string) =>
    chat.store.get<{ streaming?: boolean }>(`message-source:${messageId}`)?.streaming !== true;
  return {
    async submit(text, messageId, cue) {
      if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      return chat.submit(text, messageId, [], null, {
        version: 1, records: [], totVoice: true, ...(cue ? { totVoiceCue: cue } : {}),
      });
    },
    recent() {
      // Only the last exchange of this exact session; older history stays with Main Tot's tools.
      if (!current()) return [];
      const asked = chat.store
        .all("messages", "project_id='__workspace__' AND role='user' ORDER BY created_at DESC, rowid DESC LIMIT 20")
        .find((message) => message.text.trim() && ours(message.work_id));
      if (!asked) return [];
      const answer = chat.store
        .all("messages", "work_id=? AND role='assistant'", asked.work_id)
        .filter((message) => finished(message.id))
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .at(-1);
      const tot = answer ? speechUnits(answer.text, true).join(" ") : "";
      return [{ caller: asked.text, ...(tot ? { tot } : {}) }];
    },
    reply(workId) {
      if (!current()) return null;
      const source = chat.store.get(`work-source:${workId}`);
      const work = chat.work(workId);
      if (!work || !chat.owns(work) || source?.sessionId !== id || source.epoch !== epoch ||
          source.environmentId !== environmentId || source.threadId !== threadId ||
          chat.store.get(`chat-draft-context:${workId}`)?.totVoice !== true)
        return null;
      const messages = chat.store
        .all("messages", "work_id=? AND role='assistant'", workId)
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((message) => ({
          text: message.text,
          done: finished(message.id),
        }));
      return { status: work.status, messages };
    },
    subscribe: (listener) =>
      chat.store.subscribe((table, key) => {
        if (table === "messages" || table === "work" || key?.startsWith("message-source:"))
          listener();
      }),
  };
}
