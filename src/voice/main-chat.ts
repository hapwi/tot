import type { T3ChatCoordinator } from "../chat/coordinator.ts";
import type { ChatProviderSession } from "../shared/settings.ts";
import { personaMessageId } from "../chat/persona-threads.ts";
import { activeProjectWork, recentProjectRuns } from "../chat/project-bots.ts";
import { automationPaused } from "../chat/automation-pause.ts";
import { projectIdentity } from "../chat/specialist-routing.ts";
import type { VoiceChat, VoiceExchange, VoiceHandoff, VoicePending } from "./live-voice.ts";
import { speechUnits } from "./speakable.ts";
import { spokenProjectName, spokenProjectRequest } from "./project-request.ts";

const liveHistory = new WeakMap<T3ChatCoordinator, {
  session: Pick<ChatProviderSession, "id" | "epoch" | "environmentId" | "threadId">;
  startedAt?: number;
  exchanges: SavedExchange[];
}>();

type SavedExchange = VoiceExchange & { id: string; at: number };
const RECENT_EXCHANGES = 3;

export function mainVoiceChat(chat: T3ChatCoordinator): VoiceChat | null {
  const session = chat.session();
  if (!chat.active() || !session?.threadId.startsWith("tot-chat:")) return null;
  const { id, epoch, environmentId, threadId } = session;
  const current = () => {
    const live = chat.session();
    return chat.active() && live?.id === id && live.epoch === epoch &&
      live.environmentId === environmentId && live.threadId === threadId;
  };
  const assertCurrent = () => {
    if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
  };
  const history = () => {
    const saved = liveHistory.get(chat);
    if (saved?.session.id === id && saved.session.epoch === epoch &&
        saved.session.environmentId === environmentId && saved.session.threadId === threadId)
      return saved;
    const next = { session: { id, epoch, environmentId, threadId }, exchanges: [] };
    liveHistory.set(chat, next);
    return liveHistory.get(chat)!;
  };
  const remember = (messageId: string, caller: string, tot?: string) => {
    if (!current()) return;
    const latest = history();
    latest.exchanges = [...latest.exchanges.filter((entry) => entry.id !== messageId), {
      id: messageId, caller: caller.slice(-320), ...(tot ? { tot: tot.slice(0, 320) } : {}), at: Date.now(),
    }].slice(-RECENT_EXCHANGES);
  };
  const assertHandoffAllowed = (mayDispatch: () => boolean) => {
    assertCurrent();
    const live = chat.requireSession();
    if (!mayDispatch()) throw new Error("The call ended before I could send that.");
    const active = live.activeInputId ? chat.store.get(`provider-input:${live.activeInputId}`) : null;
    if (automationPaused(chat.store, live) || (live.activeRunId && chat.store.get(`stopped-run:${live.activeRunId}`)) ||
        (active && chat.store.get(`stop:${active.workId}`)))
      throw new Error("Tot is stopped. Resume Tot before sending that request.");
    if (chat.blockingPending().length)
      throw new Error("Answer the pending question or permission request in Tot chat first.");
    if (!chat.synchronized || live.nativeChildGate || live.state === "unverified" ||
        chat.store.get("chat-t3-runtime")?.environmentId !== environmentId)
      throw new Error("Tot is reconnecting. I couldn’t send that to the project yet.");
    return true;
  };
  const direct = new Map<string, { error?: string }>();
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
        const { messageId, persona, threadId } = (receipt ?? {}) as {
          messageId?: unknown; persona?: unknown; threadId?: unknown;
        };
        if (!botId || typeof threadId !== "string" || !threadId ||
            messageId !== personaMessageId(botId, `project-bot:${workId}:${botId}`)) return [];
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
    lastLiveStart: () => current() ? history().startedAt : undefined,
    liveStarted(at) {
      if (current()) history().startedAt = at;
    },
    projectRequest(text, messageId, mayDispatch) {
      const request = spokenProjectRequest(text);
      if (!request) return null;
      if (direct.has(messageId)) return Promise.resolve({ id: messageId });
      const registry = chat.store.get("connection");
      const available = current() && registry?.owner === "tot" && registry.environmentId === environmentId &&
        chat.store.get("chat-t3-runtime")?.environmentId === environmentId && Boolean(chat.store.get("discovery"));
      const bots = available ? chat.actAs?.projectBots() : undefined;
      if (request.kind === "inventory") {
        const names = bots?.map((bot) => bot.name);
        const answer = !names ? "I can’t see the registered projects on this host right now."
          : !names.length ? "There aren’t any projects registered in Channels."
          : names.length > 8
            ? `There are ${names.length} registered projects. The first eight are ${names.slice(0, 8).join(", ")}. The rest are in Channels.`
            : `The registered projects are ${new Intl.ListFormat("en").format(names)}.`;
        return Promise.resolve({ answer });
      }
      const find = (normalized: string) => bots?.filter((bot) => [bot.name, bot.projectIdentity?.folder]
        .some((name) => name && spokenProjectName(name) === normalized)) ?? [];
      const normalized = spokenProjectName(request.name);
      const explicitProject = normalized.endsWith(" project");
      let matches = find(normalized);
      if (!matches.length && explicitProject)
        matches = find(normalized.replace(/^the /, "").slice(0, -" project".length));
      if (matches.length > 1) {
        const folders = [...new Set(matches.flatMap((bot) => bot.projectIdentity?.folder ? [bot.projectIdentity.folder] : []))];
        return Promise.resolve({ answer: folders.length === matches.length && folders.length <= 4
          ? `I found more than one project with that name. Did you mean ${new Intl.ListFormat("en", { type: "disjunction" }).format(folders)}?`
          : "I found more than one project with that name. Which checkout did you mean?" });
      }
      const bot = matches[0];
      const delivery = chat.actAs?.delivery;
      if (!bot) return explicitProject
        ? Promise.resolve({ answer: bots ? "I couldn’t match that name to a registered project. What’s it called in Channels?"
          : "I can’t see the registered projects on this host right now." })
        : null;
      if (!delivery) return Promise.resolve({ answer: "The project bot isn’t available on this host right now." });
      return (async () => {
        const assertAllowed = () => assertHandoffAllowed(mayDispatch);
        let callerSaved = false;
        try {
          assertAllowed();
          if (!await chat.recordFact({ messageId, text, attempt: 1, role: "user" }, assertAllowed))
            throw new Error("I couldn’t save the request in Tot chat. Nothing was sent to the project.");
          callerSaved = true;
          remember(messageId, text);
          assertAllowed();
        } catch (error) {
          return { answer: error instanceof Error ? error.message : "I couldn’t send that to the project.",
            ...(callerSaved ? { saved: true as const } : {}) };
        }
        const sourceMessageId = `project-bot:${messageId}:${bot.id}`;
        const entry: { error?: string } = {};
        direct.set(messageId, entry);
        try {
          await delivery.send(bot.id, text, sourceMessageId, messageId, [], {
            fromTot: true, mayDispatch: assertAllowed,
          });
          if (!handoffs(messageId).length) entry.error = `I couldn’t confirm that ${bot.name} got the request.`;
        } catch (error) {
          const pending = chat.store.get<{ sourceMessageId?: string }[]>(`act-as-pending:${bot.id}`) ?? [];
          const message = error instanceof Error ? error.message.slice(0, 200) : "";
          const rejected = error instanceof Error && "publicTag" in error && error.publicTag === "OrchestrationV2DispatchCommandError";
          entry.error = !rejected && pending.some((item) => item.sourceMessageId === sourceMessageId)
            ? `I couldn’t confirm that ${bot.name} got the request. Check the project chat before trying again.`
            : message || `I couldn’t send the request to ${bot.name}.`;
        }
        return { id: messageId };
      })();
    },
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
    async submit(text, messageId) {
      if (!current()) throw new Error("Tot chat changed. Start a new voice call.");
      return chat.submit(text, messageId, [], null, {
        version: 1, records: [], totVoice: true,
      });
    },
    async record({ id: recordId, caller, tot, cue }) {
      assertCurrent();
      const saved = await chat.recordFact({
        messageId: `${recordId}:caller`, text: caller, attempt: 1, role: "user",
        ...(cue && tot ? { context: { version: 1, records: [], totVoice: true, totVoiceCue: tot } } : {}),
      }, assertCurrent);
      if (!saved) throw new Error("Tot chat isn’t available.");
      if (!cue && tot && !await chat.recordFact({ messageId: `${recordId}:tot`, text: tot, attempt: 1 }, assertCurrent))
        throw new Error("Tot chat isn’t available.");
      remember(recordId, caller, tot);
    },
    recent() {
      if (!current()) return [];
      const asked = chat.store
        .all("messages", "project_id='__workspace__' AND role='user' ORDER BY created_at DESC, rowid DESC LIMIT 20")
        .filter((message) => message.text.trim() && ours(message.work_id))
        .slice(0, RECENT_EXCHANGES);
      const typed = asked.toReversed().map((question): SavedExchange => {
        const answer = chat.store
          .all("messages", "work_id=? AND role='assistant'", question.work_id)
          .filter((message) => finished(message.id))
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .at(-1);
        const tot = answer ? speechUnits(answer.text, true).join(" ").slice(0, 320) : "";
        return {
          id: question.id, caller: question.text.slice(-320), ...(tot ? { tot } : {}),
          at: Date.parse(question.created_at),
        };
      });
      return [...new Map([...typed, ...history().exchanges].map((entry) => [entry.id, entry])).values()]
        .sort((a, b) => a.at - b.at)
        .slice(-RECENT_EXCHANGES)
        .map(({ id: messageId, caller, tot, at }) => {
          const workId = asked.find((question) => question.id === messageId)?.work_id ?? messageId;
          const delivered = handoffs(workId).findLast((handoff) => handoff.result !== null);
          const answer = delivered?.result ? speechUnits(delivered.result, true).join(" ").slice(0, 320) : tot;
          return { caller, ...(answer ? { tot: answer } : {}), at };
        });
    },
    reply(workId) {
      if (!current()) return null;
      const project = direct.get(workId);
      if (project) {
        const accepted = handoffs(workId);
        return accepted.length
          ? { status: "waiting_for_workers", messages: [], handoffs: accepted }
          : { status: "failed", messages: project.error ? [{ text: project.error, done: true }] : [] };
      }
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
