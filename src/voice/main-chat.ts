import type { T3ChatCoordinator } from "../chat/coordinator.ts";
import { personaMessageId } from "../chat/persona-threads.ts";
import { activeProjectWork, recentProjectRuns } from "../chat/project-bots.ts";
import { projectIdentity } from "../chat/specialist-routing.ts";
import type { VoiceChat, VoiceHandoff, VoicePending } from "./live-voice.ts";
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
  /**
   * Project bot handoffs the bot accepted for this exact voice request, with each final reply once
   * it is posted to the chat. Only the request's own delivery receipts are read; a refused or held
   * handoff has no receipt.
   */
  const voiceReceipts = chat.store.db.prepare(
    "SELECT key, value FROM settings WHERE key >= ? AND key < ? ORDER BY rowid",
  );
  const handoffs = (workId: string): VoiceHandoff[] => {
    const prefix = `act-as-delivered:project-bot:${workId}:`;
    // ':' and ';' are consecutive in SQLite's binary key order. This bounds
    // the query to the exact prefix and uses the settings primary-key index.
    const end = `act-as-delivered:project-bot:${workId};`;
    return voiceReceipts
      .all(prefix, end)
      .flatMap((row) => {
        const botId = String(row.key).slice(prefix.length);
        let receipt: unknown;
        try {
          receipt = JSON.parse(String(row.value));
        } catch {
          return [];
        }
        const { messageId, persona } = (receipt ?? {}) as { messageId?: unknown; persona?: unknown };
        if (!botId || messageId !== personaMessageId(botId, `project-bot:${workId}:${botId}`)) return [];
        const result = chat.store.get<{ text?: unknown; delivered?: unknown }>(`act-as-result:${messageId}`);
        return [{
          id: messageId,
          bot: typeof persona === "string" ? persona : "",
          result: result?.delivered === true && typeof result.text === "string" ? result.text : null,
        }];
      });
  };
  const finished = (messageId: string) =>
    chat.store.get<{ streaming?: boolean }>(`message-source:${messageId}`)?.streaming !== true;
  return {
    async runningWork(projectName) {
      if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      const view = await chat.readProjectWork(session);
      if (!view) return "The host is reconnecting. I don’t have a current activity list yet.";
      const { snapshot, live } = view;
      const identity = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const selected = projectName ? snapshot.projects.filter((project) => {
        const named = projectIdentity(project);
        return !project.deletedAt && [named.name, named.folder].some((name) =>
          name && identity(name) === identity(projectName));
      }) : [];
      if (projectName && selected.length !== 1) return selected.length
        ? "I found more than one matching project. Which one did you mean?"
        : "I couldn’t identify that project in Tot. What’s its name in Channels?";
      const project = selected[0];
      const inventory = activeProjectWork(chat.store, snapshot, project?.id);
      if (!live) {
        const known = inventory.filter((thread) => thread.status !== "waiting" && thread.status !== "queued");
        const previous = known.slice(0, 3).map((thread) =>
          thread.kind === "worker" ? `${thread.title} in ${thread.project}` : `${thread.project}’s project bot`);
        return previous.length
          ? `The last host update showed ${previous.join(", ")}. I’m reconnecting for the latest status.`
          : "The host is reconnecting. I don’t have a current activity list yet.";
      }
      const running = inventory.filter((thread) => thread.status !== "waiting" && thread.status !== "queued");
      if (!running.length) {
        const status = inventory.length
          ? "Nothing is running right now, but some work is queued or waiting."
          : project ? `Nothing is running in ${project.title} right now.` : "There’s no project work running right now.";
        const recent = project ? recentProjectRuns(snapshot, project.id)[0] : null;
        if (!recent) return status;
        const outcome = recent.status === "completed" ? "completed" :
          recent.status === "ended" ? "ended" : `ended as ${recent.status.replaceAll("_", " ")}`;
        return `${status} The latest recorded worker run, “${recent.title},” ${outcome}.`;
      }
      const names = [...new Set(running.map((thread) => thread.project))];
      const count = running.length === 1 ? "One project thread is" : `${running.length} project threads are`;
      const projectsSpoken = names.slice(0, 3).join(", ") + (names.length > 3 ? ", and other projects" : "");
      const task = running.length === 1 ? running[0]?.title?.trim().slice(0, 110) : undefined;
      return `${count} running in ${projectsSpoken}.${task ? ` The task is ${task}.` : ""}`;
    },
    async submit(text, messageId, cue) {
      if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      return chat.submit(text, messageId, [], null, {
        version: 1, records: [], totVoice: true, ...(cue ? { totVoiceCue: cue } : {}),
      });
    },
    async record({ id: recordId, caller, tot }) {
      // A native GPT-Live exchange is saved as facts: no Main Tot run starts for it.
      const assertCurrent = () => {
        if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      };
      assertCurrent();
      const saved = await chat.recordFact({ messageId: `${recordId}:caller`, text: caller, attempt: 1, role: "user" }, assertCurrent);
      if (!saved) throw new Error("Tot chat isn’t available.");
      if (tot && !await chat.recordFact({ messageId: `${recordId}:tot`, text: tot, attempt: 1 }, assertCurrent))
        throw new Error("Tot chat isn’t available.");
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
      // A request holds this turn only while its run is the session's active run.
      const live = chat.session();
      const pending: VoicePending[] = work.status === "waiting" && work.run_id &&
        live?.activeRunId === work.run_id
        ? chat.pending()
          .filter((request) => request.status === "pending" && request.sessionId === id)
          .map((request) => ({
            kind: request.kind === "question" ? "question" : "permission",
            prompt: request.questions?.[0]?.question ?? request.summary,
            // A question answered by message can be answered aloud; approvals stay in the chat.
            voice: request.kind === "question" && !request.blocking,
          }))
        : [];
      const accepted = handoffs(workId);
      return {
        status: work.status,
        messages,
        ...(pending.length ? { pending } : {}),
        ...(accepted.length ? { handoffs: accepted } : {}),
      };
    },
    subscribe: (listener) =>
      chat.store.subscribe((table, key) => {
        if (table === "messages" || table === "work" || key?.startsWith("message-source:") ||
            key?.startsWith("act-as-delivered:project-bot:") || key?.startsWith("act-as-result:"))
          listener();
      }),
  };
}
