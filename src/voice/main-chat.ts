import type { T3ChatCoordinator } from "../chat/coordinator.ts";
import type { VoiceChat } from "./live-voice.ts";

export function mainVoiceChat(chat: T3ChatCoordinator): VoiceChat | null {
  const session = chat.session();
  if (!chat.active() || !session?.threadId.startsWith("tot-chat:")) return null;
  const { id, epoch, environmentId, threadId } = session;
  const current = () => {
    const live = chat.session();
    return chat.active() && live?.id === id && live.epoch === epoch &&
      live.environmentId === environmentId && live.threadId === threadId;
  };
  return {
    async submit(text, messageId) {
      if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      return chat.submit(text, messageId, [], null, { version: 1, records: [], totVoice: true });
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
          done: chat.store.get<{ streaming?: boolean }>(`message-source:${message.id}`)?.streaming !== true,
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
