import type { Routine, RoutineRun, RoutineRunner } from "../routines.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { automationPaused } from "./automation-pause.ts";

const instanceId = "claudeAgent";

// Older schedules stored the entire check as instructions. Only recognize the
// standalone ping, never drop other work from an arbitrary reset-triggered task.
export function privateResetModel(routine: Routine) {
  const schedule = routine.schedule;
  if (schedule.type !== "provider_reset" || schedule.instanceId !== instanceId ||
      schedule.windowId !== "five_hour" || routine.actAs || routine.projectId || routine.apps?.length)
    return;
  return /^Start a new test thread using Claude provider claudeAgent and model (claude-haiku-[\d-]+)\. Send the minimal prompt ['"]Reply OK['"]\. Report failure if the requested model or account is unavailable; do not substitute another provider or model\. Do not claim the usage window started without verification\.$/.exec(routine.prompt.trim())?.[1];
}

type Result = ReturnType<RoutineRunner["inspect"]>;
type Probe = Result & { started: number; environmentId: string; fingerprint?: string };
const key = (run: RoutineRun) => `private-reset:${run.id}`;
const thread = (run: RoutineRun) => `reset-${run.id}`;
const message = (run: RoutineRun) => `ping-${run.id}`;

export function claudeResetRunner(chat: T3ChatCoordinator): RoutineRunner {
  const read = (run: RoutineRun) => chat.store.get<Probe>(key(run));
  const ready = () => !chat.closed && chat.active() && chat.synchronized &&
    !!chat.session() && !automationPaused(chat.store, chat.session());
  return {
    ready,
    inspect(run) {
      const probe = read(run);
      return probe ? { status: probe.status, error: probe.error, outcome: probe.outcome }
        : { status: "pending", error: null };
    },
    async start(run, mayDispatch) {
      if (!ready() || !mayDispatch() || read(run) || !run.privateResetModel) return;
      const session = chat.requireSession();
      const threadId = thread(run);
      const modelSelection = { instanceId, model: run.privateResetModel, options: [] };
      const probe: Probe = { started: Date.now(), environmentId: session.environmentId, status: "running", error: null };
      try {
        const config = await chat.rpc.request("server.getConfig", {});
        const account = config.providers.find(p => p?.instanceId === instanceId && p.driver === instanceId);
        if (!mayDispatch() || !ready() || chat.session()?.id !== session.id) return;
        if (!account?.enabled) throw new Error("Claude provider unavailable.");
        if (account.auth.status !== "authenticated") throw new Error("Claude account not authenticated.");
        if (account.status === "error" || account.availability === "unavailable")
          throw new Error("Claude provider unavailable.");
        if (!account.models.some(m => m.slug === modelSelection.model))
          throw new Error(`Claude model ${modelSelection.model} unavailable. No other model was used.`);
        probe.fingerprint = account.usageLimits?.credentialFingerprint ?? undefined;
        await chat.command({
          type: "thread.create", commandId: `create:${threadId}`, threadId, projectId: session.projectId,
          title: run.title, modelSelection, runtimeMode: "approval-required", interactionMode: "default",
          branch: null, worktreePath: null, createdBy: "system", creationSource: "server",
        });
        if (!mayDispatch() || !ready() || chat.session()?.id !== session.id) {
          await chat.command({ type: "thread.archive", commandId: `archive:${threadId}`, threadId });
          return;
        }
        // Journal before sending. An ambiguous response is reconciled by message ID, never resent.
        chat.store.set(key(run), probe);
        await chat.command({
          type: "message.dispatch", commandId: `send:${threadId}`, threadId, messageId: message(run),
          modelSelection, text: "Reply OK", attachments: [], createdBy: "system", creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Claude check could not start.";
        chat.store.set(key(run), { ...probe, status: read(run) ? "unconfirmed" : "failed", error: reason });
      }
    },
    async refresh(run) {
      const probe = read(run);
      if (!probe || !["running", "unconfirmed"].includes(probe.status)) return;
      const threadId = thread(run);
      const expired = Date.now() - probe.started > 120_000;
      const finish = async (result: Result) => {
        chat.store.set(key(run), { ...probe, ...result });
        await chat.command({ type: "thread.archive", commandId: `archive:${threadId}`, threadId }).catch(() => {});
      };
      try {
        if (chat.session()?.environmentId !== probe.environmentId) throw new Error("Claude host unavailable.");
        const projection = await chat.rpc.request("orchestration.getThreadProjection", { threadId });
        const turn = projection.runs.find(r => r.userMessageId === message(run));
        if (!turn || ["preparing", "starting", "queued", "running", "waiting"].includes(turn.status)) {
          if (!expired) return;
          if (turn) await chat.command({ type: "run.interrupt", threadId, runId: turn.id,
            commandId: `stop:${threadId}`, holdQueue: true });
          return finish({ status: "failed", error: probe.error ?? "Claude did not complete the check within two minutes." });
        }
        const reply = projection.messages.findLast(m => m.role === "assistant" && m.runId === turn.id && !m.streaming);
        if (turn.status !== "completed" || turn.providerInstanceId !== instanceId ||
            turn.modelSelection.model !== run.privateResetModel || reply?.text.trim() !== "OK")
          return finish({ status: "failed", error: `Claude check ended as ${turn.status} without a verified OK from ${run.privateResetModel}.` });
        await chat.rpc.request("server.refreshProviders", { instanceId, fresh: true });
        const config = await chat.rpc.request("server.getConfig", {});
        const account = config.providers.find(p => p?.instanceId === instanceId && p.driver === instanceId);
        const limits = account?.usageLimits;
        if (!account?.enabled || account.auth.status !== "authenticated" ||
            (probe.fingerprint && limits?.credentialFingerprint !== probe.fingerprint))
          return finish({ status: "failed", error: "Could not verify the same Claude account after the check." });
        const reset = limits?.windows.find(w => w?.id === "five_hour")?.resetsAt;
        if (!limits || limits.unavailable || !(Date.parse(limits.checkedAt) >= probe.started && Date.parse(limits.checkedAt) <= Date.now()) ||
            !reset || !(Date.parse(reset) > Date.now()))
          throw new Error("Haiku replied OK, but Claude has not confirmed a fresh five-hour window.");
        return finish({ status: "succeeded", error: null, outcome: { runId: turn.id, messageId: reply.id,
          text: `${run.privateResetModel} replied OK. Claude five-hour window resets at ${reset}.`, delivered: false } });
      } catch (error) {
        if (!expired) return;
        const failure = { status: "failed" as const,
          error: error instanceof Error ? error.message : "Could not verify the Claude window." };
        if (chat.session()?.environmentId === probe.environmentId) return finish(failure);
        chat.store.set(key(run), { ...probe, ...failure });
      }
    },
  };
}
