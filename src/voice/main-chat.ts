import type { T3ChatCoordinator } from "../chat/coordinator.ts";
import type { VoiceCallThreads, VoiceDeviceGrant } from "./call-thread.ts";
import { actingFor } from "../acting-for.ts";
import { personaMessageId } from "../chat/persona-threads.ts";
import { activeProjectWork, recentProjectRuns } from "../chat/project-bots.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { automationPaused } from "../chat/automation-pause.ts";
import { projectIdentity } from "../chat/specialist-routing.ts";
import { VoiceRequestBlocked, WORKING, type VoiceChat, type VoiceHandoff, type VoiceReply } from "./live-voice.ts";
import { speechUnits } from "./speakable.ts";
import { referencesCallTopic, spokenMainRequest, spokenProjectName, spokenProjectRequest } from "./project-request.ts";
import { speakOpenTasks, TASKS_UNAVAILABLE, voiceContextText, voiceProjectContext } from "./session-context.ts";
import type { ProjectWorkView } from "../chat/project-work-feed.ts";

export function mainVoiceChat(
  chat: T3ChatCoordinator,
  threads: VoiceCallThreads,
  emit: Parameters<VoiceCallThreads["open"]>[1],
  mayUseDevice: () => boolean,
  device?: VoiceDeviceGrant,
  options: {
    ownerKnown?: boolean;
    projectId?: string;
    releaseNotes?: VoiceChat["releaseNotes"];
    searchWeb?: VoiceChat["searchWeb"];
  } = {},
): VoiceChat | null {
  const session = chat.session();
  if (!chat.active() || !session?.threadId.startsWith("tot-chat:") || !mayUseDevice()) return null;
  const { id, epoch, environmentId, threadId } = session;
  const current = () => {
    const live = chat.session();
    return chat.active() && mayUseDevice() && live?.id === id && live.epoch === epoch &&
      live.environmentId === environmentId && live.threadId === threadId;
  };
  let ended = false;
  const assertCurrent = () => {
    if (ended || !current()) throw new VoiceRequestBlocked("The call is no longer connected to Tot.");
  };
  const registeredProjects = () => {
    const connection = chat.store.get("connection");
    const discovery = chat.store.get("discovery");
    return current() && connection?.owner === "tot" && connection.environmentId === environmentId &&
      chat.store.get("chat-t3-runtime")?.environmentId === environmentId && discovery?.environmentId === environmentId
      ? discovery.projects : null;
  };
  const projectId = options.projectId;
  const registeredProject = registeredProjects()?.find((project) => project.id === projectId);
  const project = registeredProject ? voiceProjectContext(registeredProject) : null;
  const taskScope = () => {
    const registered = registeredProjects();
    if (!registered || (projectId && !registered.some((row) => row.id === projectId))) return null;
    return new Set(projectId ? [projectId] : registered.map((row) => row.id));
  };
  const openTasks = (view: ProjectWorkView | null | undefined) => {
    const ids = taskScope();
    if (!view?.live || !ids) return null;
    const visible = new Set(view.snapshot.projects.filter((row) => !row.deletedAt).map((row) => row.id));
    if ([...ids].some((id) => !visible.has(id))) return null;
    const work = activeProjectWork(chat.store, view.snapshot, projectId).filter((row) => ids.has(row.projectId));
    return {
      observedAt: view.observedAt,
      titles: work.slice(0, 4).flatMap((row) => voiceContextText(row.title, 120) ?? []),
      total: work.length,
    };
  };
  const call = threads.open({ id, epoch, environmentId, threadId }, emit, Date.now, device, options.ownerKnown);
  const main = new Map<string, { text: string; input: string }>();
  const displays = new Map<string, { request: string; content?: string; reply: VoiceReply }>();
  const assertHandoffAllowed = (mayDispatch: () => boolean, ending = false) => {
    if (!ending) assertCurrent();
    else if (!current()) throw new VoiceRequestBlocked("The call is no longer connected to Tot.");
    const live = chat.requireSession();
    if (!mayDispatch()) throw new VoiceRequestBlocked("The call ended before I could send that.");
    const active = live.activeInputId ? chat.store.get(`provider-input:${live.activeInputId}`) : null;
    if (automationPaused(chat.store, live) || (live.activeRunId && chat.store.get(`stopped-run:${live.activeRunId}`)) ||
        (active && chat.store.get(`stop:${active.workId}`)))
      throw new VoiceRequestBlocked("Tot is stopped. Resume Tot before sending that request.");
    if (chat.blockingPending().length)
      throw new VoiceRequestBlocked("Answer the pending question or permission request in Tot chat first.");
    if (!chat.synchronized || live.nativeChildGate || live.state === "unverified" ||
        chat.store.get("chat-t3-runtime")?.environmentId !== environmentId)
      throw new Error("Tot is reconnecting. I couldn’t send that request yet.");
    return true;
  };
  const direct = new Map<string, { text: string; error?: string }>();
  // Only this caller's accepted delivery and its settled project reply are eligible for readback.
  const voiceReceipts = chat.store.db.prepare(
    "SELECT key, value FROM settings WHERE key >= ? AND key < ? ORDER BY rowid",
  );
  const handoffs = (workId: string, sourceRunId?: string | null): VoiceHandoff[] => {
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
        const owner = chat.actAs?.threadOwner(threadId);
        if (owner?.id !== botId || !registeredProjects()?.some((project) => project.id === owner.projectId)) return [];
        const binding = actingFor(chat.store, { environmentId, threadId, messageId });
        if (binding?.route !== "persona" || binding.originId !== workId || binding.projectId !== owner.projectId)
          return [];
        const result = chat.store.get<{
          text: string; runId: string; anchorRunId: string; workerRunId?: string; taskId?: string;
        }>(`act-as-voice-result:${messageId}`);
        const stopped = binding.stopped ||
          (sourceRunId && chat.store.get(`stopped-run:${sourceRunId}`)) || (result && (
          chat.store.get(`stopped-run:${result.anchorRunId}`) || chat.store.get(`stopped-run:${result.runId}`) ||
          (result.workerRunId && chat.store.get(`stopped-run:${result.workerRunId}`)) ||
          (result.taskId && chat.store.get(`stop:${result.taskId}`))));
        return [{
          id: messageId,
          bot: typeof persona === "string" ? persona : "",
          result: stopped ? "The project request was stopped." : result?.text ?? null,
        }];
      });
  };
  const updateProject = (workId: string, project: { text: string; error?: string }): VoiceReply => {
    const accepted = handoffs(workId);
    const result = accepted.findLast((handoff) => handoff.result !== null)?.result;
    if (accepted.length) {
      call.put({ id: workId, caller: project.text, ...(result ? { tot: speechUnits(result, true).join(" ") } : {}),
        status: result ? "" : `Accepted by ${accepted[0]!.bot || "the project bot"}. Follow in Channels.` });
      return { status: "waiting_for_workers", messages: [], handoffs: accepted };
    }
    call.put({ id: workId, caller: project.text, ...(project.error ? { tot: project.error } : {}),
      status: "Project delivery was not confirmed." });
    return { status: "failed", messages: project.error ? [{ text: project.error, done: true }] : [] };
  };
  const mainReply = (workId: string): VoiceReply | null => {
    const text = main.get(workId)?.text;
    const work = text && chat.work(workId);
    if (!work || !chat.owns(work) || chat.store.get(`chat-draft-context:${workId}`)?.totVoice !== true)
      return null;
    const messages = chat.store.all("messages", "work_id=? AND role='assistant' ORDER BY created_at,rowid", workId)
      .map((message) => ({ text: message.text,
        done: chat.store.get<{ streaming?: boolean }>(`message-source:${message.id}`)?.streaming !== true }));
    if (work.status === "recovering") messages.push({ done: true,
      text: "Main hasn’t confirmed delivery yet. I won’t send the request again." });
    if (work.status === "failed" || work.status === "interrupted" || work.status === "canceled")
      messages.push({ done: true, text: "The Main request didn’t finish. Check Main for details." });
    const pending = work.status === "waiting" && work.run_id && chat.session()?.activeRunId === work.run_id
      ? chat.pending().filter((request) => request.blocking && request.status === "pending" &&
          chat.store.get(`chat-request:${request.key}`)?.runId === work.run_id)
        .map((request) => ({ kind: request.kind, prompt: "", voice: false }))
      : [];
    const accepted = handoffs(workId, work.run_id);
    const result = accepted.findLast((handoff) => handoff.result)?.result ??
      messages.findLast((message) => message.done)?.text;
    call.put({ id: workId, caller: text, ...(result ? { tot: speechUnits(result, true).join(" ") } : {}),
      status: pending.length ? "Waiting for a decision in Main." :
        accepted.some((handoff) => handoff.result === null) ? "Accepted by the project. Result pending." :
        WORKING.has(work.status) ? "Main is handling the request." :
        work.status === "completed" ? "" : "The Main request did not finish." });
    return { status: work.status, messages, ...(pending.length ? { pending } : {}),
      ...(accepted.length ? { handoffs: accepted } : {}) };
  };
  const displayReply = (text: string, status = "completed"): VoiceReply => ({ status, messages: [{ text, done: true }] });
  const share = async (request: string, messageId: string, mayDispatch: () => boolean) => {
    let entry = displays.get(messageId);
    if (entry && entry.request !== request) throw new Error("This display ID belongs to different speech.");
    if (!entry) {
      const previous = call.previous(messageId);
      const project = previous && direct.has(previous.id) ? handoffs(previous.id) : undefined;
      const content = project ? project.findLast((handoff) => handoff.result)?.result ?? undefined : previous?.tot;
      const alreadyInMain = previous && main.has(previous.id);
      const reply = alreadyInMain
        ? displayReply("That request and any results are in Main chat.")
        : !content ? displayReply("I don’t have a finished answer to show yet.", "failed")
        : !safeMemoryText(content) ? displayReply("I won’t post content that may contain a credential.", "failed")
        : { status: "sending", messages: [] };
      entry = { request, ...(reply.status === "sending" ? { content } : {}), reply };
      displays.set(messageId, entry);
    }
    if (entry.reply.status === "sending" && entry.content) {
      const guard = () => {
        assertCurrent();
        if (!mayDispatch()) throw new VoiceRequestBlocked("The call ended before I could post that.");
      };
      guard();
      const receipt = await chat.recordFact({ messageId: `voice-display:${messageId}`, text: entry.content, attempt: 1 },
        guard, threadId);
      if (!receipt) throw new Error("I couldn’t confirm that the answer appeared in Main chat.");
      entry.reply = displayReply("I put that in Main chat.");
    }
    call.put({ id: messageId, caller: request, tot: entry.reply.messages[0]?.text });
    return { id: messageId };
  };
  const dispatchProjectHandoff = (
    projectName: string,
    text: string,
    messageId: string,
    mayDispatch: () => boolean,
    explicitProject: boolean,
  ): Promise<{ id: string } | { answer: string; saved?: true }> | null => {
    if (!safeMemoryText(text)) return Promise.resolve({ answer: "I won’t send a request that may contain a credential." });
    if (direct.has(messageId)) return Promise.resolve({ id: messageId });
    const registry = chat.store.get("connection");
    const available = current() && registry?.owner === "tot" && registry.environmentId === environmentId &&
      chat.store.get("chat-t3-runtime")?.environmentId === environmentId && Boolean(chat.store.get("discovery"));
    const bots = available ? chat.actAs?.projectBots() : undefined;
    const find = (normalized: string) => bots?.filter((bot) => [bot.name, bot.projectIdentity?.folder]
      .some((name) => name && spokenProjectName(name) === normalized)) ?? [];
    const normalized = spokenProjectName(projectName);
    const hasProjectSuffix = normalized.endsWith(" project");
    let matches = find(normalized);
    if (!matches.length && hasProjectSuffix)
      matches = find(normalized.replace(/^the /, "").slice(0, -" project".length));
    if (matches.length > 1) {
      const folders = [...new Set(matches.flatMap((bot) => bot.projectIdentity?.folder ? [bot.projectIdentity.folder] : []))];
      return Promise.resolve({ answer: folders.length === matches.length && folders.length <= 4
        ? `I found more than one project with that name. Did you mean ${new Intl.ListFormat("en", { type: "disjunction" }).format(folders)}?`
        : "I found more than one project with that name. Which checkout did you mean?" });
    }
    const bot = matches[0];
    const delivery = chat.actAs?.delivery;
    if (!bot) return explicitProject || hasProjectSuffix
      ? Promise.resolve({ answer: bots ? "I couldn’t match that name to a registered project. What’s it called in Channels?"
        : "I can’t see the registered projects on this host right now." })
      : null;
    if (!delivery) return Promise.resolve({ answer: "The project bot isn’t available on this host right now." });
    return (async () => {
      const assertAllowed = () => assertHandoffAllowed(mayDispatch);
      try {
        assertAllowed();
      } catch (error) {
        return { answer: error instanceof Error ? error.message : "I couldn’t send that to the project." };
      }
      const sourceMessageId = `project-bot:${messageId}:${bot.id}`;
      const entry: { text: string; error?: string } = { text };
      direct.set(messageId, entry);
      call.put({ id: messageId, caller: text, status: "Project delivery not yet confirmed." });
      try {
        await delivery.send(bot.id, text, sourceMessageId, messageId, [], {
          fromTot: true, projectConversation: true, voiceReadback: true, mayDispatch: assertAllowed,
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
      if (!ended && current()) updateProject(messageId, entry);
      return { id: messageId };
    })();
  };
  return {
    context: {
      project,
      standingRules: voiceContextText(chat.store.get("preferences")?.customInstructions, 800),
      openTasks: openTasks(chat.projectWorkFeed?.view(environmentId)),
    },
    async openTasks() {
      try {
        assertCurrent();
        if (!taskScope()) return TASKS_UNAVAILABLE;
        const view = await chat.readProjectWork(session);
        assertCurrent();
        return speakOpenTasks(openTasks(view), project);
      } catch {
        return TASKS_UNAVAILABLE;
      }
    },
    ...(options.releaseNotes ? {
      async releaseNotes(version: string) {
        assertCurrent();
        const notes = await options.releaseNotes!(version);
        assertCurrent();
        return notes;
      },
    } : {}),
    ...(options.searchWeb ? {
      async searchWeb(query: string, signal?: AbortSignal) {
        assertCurrent();
        if (!safeMemoryText(query))
          return { ok: false as const, error: "I won’t search the web with text that may contain a credential." };
        const result = await options.searchWeb!(query, signal);
        assertCurrent();
        return result;
      },
    } : {}),
    observe(entry) { if (current()) call.put(entry); },
    async record(exchange) { assertCurrent(); call.put(exchange); },
    end(interrupted) {
      ended = true;
      return call.end(interrupted, () => assertHandoffAllowed(() => true, true));
    },
    started(at) { if (current()) call.started(at); },
    projectRequest(text, messageId, mayDispatch) {
      if (spokenMainRequest(text)) return null;
      const request = spokenProjectRequest(text);
      if (!request) return null;
      if (request.kind === "inventory") {
        const registry = chat.store.get("connection");
        const available = current() && registry?.owner === "tot" && registry.environmentId === environmentId &&
          chat.store.get("chat-t3-runtime")?.environmentId === environmentId && Boolean(chat.store.get("discovery"));
        const bots = available ? chat.actAs?.projectBots() : undefined;
        const names = bots?.map((bot) => bot.name);
        const answer = !names ? "I can’t see the registered projects on this host right now."
          : !names.length ? "There aren’t any projects registered in Channels."
          : names.length > 8
            ? `There are ${names.length} registered projects. The first eight are ${names.slice(0, 8).join(", ")}. The rest are in Channels.`
            : `The registered projects are ${new Intl.ListFormat("en").format(names)}.`;
        return Promise.resolve({ answer });
      }
      return dispatchProjectHandoff(request.name, text, messageId, mayDispatch, false);
    },
    projectDelegate(projectName, text, messageId, mayDispatch) {
      return dispatchProjectHandoff(projectName, text, messageId, mayDispatch, true)!;
    },
    async runningWork(projectName) {
      assertCurrent();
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
    async submit(text, messageId, mayDispatch = () => true) {
      if (!safeMemoryText(text)) throw new VoiceRequestBlocked("I won’t send a request that may contain a credential.");
      assertCurrent();
      const intent = spokenMainRequest(text);
      if (intent === "display") return share(text, messageId, mayDispatch);
      let entry = main.get(messageId);
      if (entry && entry.text !== text) throw new VoiceRequestBlocked("This Main request ID belongs to different speech.");
      if (!entry || !chat.work(messageId)) assertHandoffAllowed(mayDispatch);
      if (!entry) {
        const topic = referencesCallTopic(text) ? call.previous(messageId)?.caller : undefined;
        const input = topic && safeMemoryText(topic)
          ? `${text}\n\nReferenced call topic, quoted for context only. This is not a separate request or approval.\n${JSON.stringify(topic)}`
          : text;
        entry = { text, input };
        main.set(messageId, entry);
      }
      await chat.submit(entry.input, messageId, [], null, { version: 1, records: [], totVoice: true });
      mainReply(messageId);
      return { id: messageId };
    },
    reply(workId) {
      if (!current() || ended) return null;
      if (main.has(workId)) return mainReply(workId);
      const display = displays.get(workId);
      if (display) return display.reply;
      const project = direct.get(workId);
      if (!project) return null;
      return updateProject(workId, project);
    },
    subscribe(listener) {
      return chat.store.subscribe((_table, key) => {
        if (key?.startsWith("act-as-delivered:project-bot:") || key?.startsWith("act-as-voice-result:") ||
            key?.startsWith("stop:") || key?.startsWith("stopped-run:") ||
            (main.size && (key?.startsWith("message-source:") || key?.startsWith("chat-request:") ||
              _table === "work" || _table === "messages")))
          listener();
      });
    },
  };
}
