import { routineTools } from "../routines.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";

const {
  actAs: _actAs,
  projectId: _projectId,
  ...properties
} = routineTools[0]!.inputSchema.properties;
export const personaRoutineTool: McpTool = {
  ...routineTools[0]!,
  description:
    "Check or manage your persona’s own routines and reminders. For questions about whether, when, or why a routine ran, use action=list to find it and action=history with its id to read the recorded outcome. Runs may happen in a separate thread, so do not infer their status from this chat. Reads need no scheduling instruction. To create or change a routine, quote the user’s current scheduling instruction in evidence and keep clientRequestId stable on retry. For a one-time reminder use schedule:{type:'once',runAt:'ISO timestamp with UTC offset'} and the user's IANA timeZone. Tot derives your identity; do not supply actAs or projectId. Jobs retain existing account permissions. Report the saved timezone and nextRunAt.",
  inputSchema: { ...routineTools[0]!.inputSchema, properties },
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
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)))
    throw new Error(
      "Use only the persona routine fields; Tot derives the owner and source request.",
    );
  const owner = (current: ChatProjection) => {
    const persona = chat.actAs
      ?.list()
      // Thread identities vary by persona; a shared membership index would lose the owner association.
      // react-doctor-disable-next-line react-doctor/js-set-map-lookups
      .find((persona) => chat.actAs!.threadIdsOf(persona.id).includes(current.thread.id));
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
    return { persona, run, input };
  };
  const initial = owner(projection);
  const owned = scheduler.view().routines.filter((routine) => routine.actAs === initial.persona.id);
  const action = String(args.action);
  if (action === "list")
    return result({
      owner: initial.persona.id,
      timezone: scheduler.view().timezone,
      total: owned.length,
      routines: owned.slice(0, 20),
    });
  if (args.id !== undefined && !owned.some((routine) => routine.id === args.id))
    throw new Error("Choose a routine owned by this persona.");
  if (action === "history")
    return result(
      (args.id ? owned.filter((routine) => routine.id === args.id) : owned)
        .flatMap((routine) => scheduler.history(routine.id))
        .toSorted((a, b) => b.scheduledFor.localeCompare(a.scheduledFor))
        .slice(0, 20),
    );
  if (!["create", "update", "pause", "resume", "delete"].includes(action))
    throw new Error("Choose a supported routine action.");
  if (action !== "create" && !args.id) throw new Error("Choose a routine owned by this persona.");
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
  const main = await chat.rpc.request("orchestration.getThreadProjection", {
    threadId: chat.requireSession().threadId,
  });
  assertCurrent();
  const message = main.messages.find(
    (message) =>
      message.id === sourceWorkId && message.role === "user" && !message.delegatedCompletion,
  );
  const text = message?.text.replace(/\n\n<tot-act-as>[^\n]*<\/tot-act-as>\s*$/, "");
  if (
    !text ||
    typeof args.evidence !== "string" ||
    !args.evidence.trim() ||
    !text.includes(args.evidence)
  )
    throw new Error("Routine changes need the exact current user's scheduling instruction.");
  const current = owner(await chat.nativeMcp.childScope(claims, true));
  assertCurrent();
  if (
    current.persona.id !== initial.persona.id ||
    current.run.id !== initial.run.id ||
    current.input !== initial.input ||
    chat.store.get(`stop:${sourceWorkId}`)
  )
    throw new Error("The persona's scheduling request changed or was stopped.");
  return result(scheduler.command({ ...args, actAs: initial.persona.id }, sourceWorkId));
}
