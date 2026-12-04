import { routineTools } from "../routines.ts";
import { actingFor } from "../acting-for.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";

const {
  actAs: _actAs,
  projectId: _projectId,
  ...properties
} = routineTools[0]!.inputSchema.properties;
const { useHostBrowser: _useHostBrowser, ...projectProperties } = properties;
export const personaRoutineTool: McpTool = {
  ...routineTools[0]!,
  description:
    "Check or manage your persona’s own routines and reminders. For questions about whether, when, or why a routine ran, use action=list to find it and action=history with its id to read the recorded outcome. Runs may happen in a separate thread, so do not infer their status from this chat. Reads need no scheduling instruction. To create or change a routine, quote the user’s current scheduling instruction in evidence and keep clientRequestId stable on retry. To repair an old browser binding, use action=update with useHostBrowser=true only if the user explicitly asks to use the host browser. This affects future runs only and does not copy sign-ins. For a one-time reminder use schedule:{type:'once',runAt:'ISO timestamp with UTC offset'} and the user's IANA timeZone. Tot derives your identity; do not supply actAs or projectId. Jobs retain existing account permissions. Report the saved timezone and nextRunAt.",
  inputSchema: { ...routineTools[0]!.inputSchema, properties },
};
export const projectBotRoutineTool: McpTool = {
  ...personaRoutineTool,
  description:
    "Check or manage your own project’s routines. Use action=list to find the schedule and action=history with its id to verify when and why it ran. Runs happen separately from this chat. Reads do not need a scheduling instruction. To create, update, pause, resume or delete a routine, quote the user’s current scheduling instruction in evidence. Keep clientRequestId stable on retry. Tot derives your registered project; do not supply projectId or actAs. Project occurrences run with the saved project and its existing approvals, not in this chat.",
  inputSchema: { ...routineTools[0]!.inputSchema, properties: projectProperties },
};
const active = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const result = (value: unknown): McpResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: (Array.isArray(value) ? { history: value } : value) as Record<string, unknown>,
});

export async function personaRoutine(
  chat: T3ChatCoordinator,
  claims: Record<string, unknown>,
  args: Record<string, unknown>,
  projection: ChatProjection,
  assertCurrent: () => void,
): Promise<McpResult> {
  assertCurrent();
  const scheduler = chat.routines;
  if (!scheduler) throw new Error("Tot routines are unavailable on this host.");
  const scopeProperties = projection.thread.id.startsWith("tot-project-bot:") ? projectProperties : properties;
  if (Object.keys(args).some((key) => !Object.hasOwn(scopeProperties, key)))
    throw new Error(
      "Use only the routine fields; Tot derives the owner and source request.",
    );
  const owner = (current: ChatProjection) => {
    const persona = chat.actAs?.threadOwner(current.thread.id);
    const projectId = persona?.projectBot ? persona.projectId : undefined;
    const provider = current.providerThreads.find(
      (provider) =>
        provider.providerInstanceId === claims.providerInstanceId &&
        provider.providerSessionId === claims.runtimeProviderSessionId,
    );
    const run = current.runs
      .filter((run) => run.providerThreadId === provider?.id && active.has(run.status))
      .toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (
      !persona ||
      (persona.projectBot && (!projectId || projectId !== current.thread.projectId)) ||
      !provider ||
      !run ||
      current.thread.id !== claims.threadId ||
      current.thread.deletedAt ||
      current.thread.archivedAt ||
      (current.thread.activeProviderThreadId &&
        current.thread.activeProviderThreadId !== provider.id) ||
      chat.store.get(`stopped-run:${run.id}`)
    )
      throw new Error("The registered persona provider session is no longer active.");
    // An accepted steer is the current scheduling request; a queued input grants no authority yet.
    const input =
      current.messages.findLast((message) => message.role === "user" && message.runId === run.id)
        ?.id ?? run.userMessageId;
    return { persona, projectId, run, input };
  };
  const initial = owner(projection);
  const view = scheduler.view();
  const owns = (routine: (typeof view.routines)[number]) =>
    initial.projectId
      ? routine.projectId === initial.projectId && !routine.actAs
      : routine.actAs === initial.persona.id && !routine.projectId;
  const owned = view.routines.filter(owns);
  const action = String(args.action);
  const only = args.id ? owned.filter((routine) => routine.id === args.id) : owned;
  const scope = initial.projectId ? "this project" : "this persona";
  if (args.id !== undefined && !owned.some((routine) => routine.id === args.id))
    throw new Error(`Choose a routine owned by ${scope}.`);
  if (action === "list")
    return result({
      owner: initial.persona.id,
      ...(initial.projectId ? { projectId: initial.projectId } : {}),
      timezone: view.timezone,
      total: only.length,
      routines: only.slice(0, 20),
    });
  if (action === "history")
    return result(
      only
        .flatMap((routine) => scheduler.history(routine.id))
        .toSorted((a, b) => b.scheduledFor.localeCompare(a.scheduledFor))
        .slice(0, 20),
    );
  if (!["create", "update", "pause", "resume", "delete"].includes(action))
    throw new Error("Choose a supported routine action.");
  if (action !== "create" && !args.id) throw new Error(`Choose a routine owned by ${scope}.`);
  const source = initial.input
    ? chat.store.get<{ sourceWorkId?: string }>(
        `persona-browser-input:${projection.thread.id}:${initial.input}`,
      )
    : undefined;
  if (
    !initial.input ||
    !source?.sourceWorkId ||
    chat.store.get(`persona-request-kind:${projection.thread.id}:${initial.input}`) !== "user"
  )
    throw new Error(
      "Routine changes need a direct user scheduling request, not a scheduled occurrence or helper completion.",
    );
  const sourceWorkId = source.sourceWorkId;
  const session = chat.requireSession();
  let text: string | undefined;
  if (chat.store.get(`project-conversation:${initial.input}`)) {
    // Direct project/persona chat never inserts a Main Tot message. The immutable intake
    // receipt contains just the user's words, without the helper's prefix or its saved skill.
    const raw = chat.store.get<string>(`project-bot-input:${sourceWorkId}`);
    let receipt: unknown;
    try { if (raw) receipt = JSON.parse(raw); } catch { /* An invalid receipt grants no authority. */ }
    const directInput = projection.messages.find((message) =>
      message.id === initial.input && message.threadId === projection.thread.id &&
      message.role === "user" && message.createdBy === "user" &&
      message.creationSource === "server" && !message.delegatedCompletion);
    const binding = actingFor(chat.store, {
      environmentId: session.environmentId,
      threadId: projection.thread.id,
      messageId: initial.input,
    });
    if (directInput && Array.isArray(receipt) && receipt[0] === session.id &&
        receipt[1] === session.epoch && receipt[2] === session.environmentId &&
        receipt[4] === initial.persona.id && typeof receipt[5] === "string" &&
        binding?.route === "persona" && binding.originId === sourceWorkId && !binding.stopped)
      text = receipt[5];
  } else {
    const main = await chat.rpc.request("orchestration.getThreadProjection", {
      threadId: session.threadId,
    });
    assertCurrent();
    const message = main.messages.find((message) =>
      main.thread.id === session.threadId && message.id === sourceWorkId &&
      message.role === "user" && !message.delegatedCompletion);
    text = message?.text.replace(/\n\n<tot-act-as>[^\n]*<\/tot-act-as>\s*$/, "");
  }
  if (
    !text ||
    typeof args.evidence !== "string" ||
    !args.evidence.trim() ||
    !text.includes(args.evidence)
  )
    throw new Error("Routine changes need the exact current user's scheduling instruction.");
  const command = initial.projectId
    ? { ...args, ...(action === "create" ? { projectId: initial.projectId } : {}) }
    : { ...args, actAs: initial.persona.id };
  const commit = await scheduler.prepareCommand(
    command,
    sourceWorkId,
    initial.projectId
      ? {
          runtimeMode: projection.thread.runtimeMode,
          interactionMode: projection.thread.interactionMode,
        }
      : undefined,
  );
  const current = owner(await chat.nativeMcp.childScope(claims, true));
  assertCurrent();
  if (
    current.persona.id !== initial.persona.id ||
    current.projectId !== initial.projectId ||
    current.run.id !== initial.run.id ||
    current.input !== initial.input ||
    chat.store.get(`stop:${sourceWorkId}`)
  )
    throw new Error("The scheduling request changed or was stopped.");
  if (
    action !== "create" &&
    !scheduler.list().some((routine) => routine.id === args.id && owns(routine))
  )
    throw new Error(`Choose a routine owned by ${scope}.`);
  return result(commit());
}
