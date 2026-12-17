import { isRecord, errorMessage } from "./shared/json.ts";
import type { InputQuestion } from "../native-viewers/src/lib/api.ts";
import type { CoordinatorRow, WorkRow } from "./shared/records.ts";
import type { PendingInputRecord, PendingAnswerInput } from "./shared/pending-input.ts";
/**
 * `liveUntil`: until then the thread may be asking, so it is checked on every pass rather than
 * every two minutes. A question can outlive its run, so a finished worker stays live a while.
 */
type QuestionTarget = {
  threadId: string;
  projectId?: string;
  title: string;
  workId: string;
  liveUntil: number;
};
type NativeQuestionTarget = {
  projectId: string;
  projectTitle: string;
  title: string;
  runId: string;
  requestIds: string[];
};
type ResolveNativeQuestions = (
  environmentId: string,
  threadId: string,
) => Promise<NativeQuestionTarget | null>;

const settledWorkerStatuses = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);
const SETTLED_WORKER_LIVE_MS = 15 * 60 * 1000;
const workerLiveUntil = (worker: { status?: string; completedAt?: string | null }) => {
  if (!settledWorkerStatuses.has(String(worker.status ?? ""))) return Infinity;
  const completed = Date.parse(worker.completedAt ?? "");
  return Number.isFinite(completed) ? completed + SETTLED_WORKER_LIVE_MS : 0;
};
import type { T3 } from "./t3.ts";
import { type Connections, workerEnvironment } from "./connections.ts";
import { createHash } from "node:crypto";
import type { Store } from "./store.ts";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp = () => new Date().toISOString();
const inactiveWorkStatuses = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
  "blocked",
]);

// These are questions, never permission requests. T3's dedicated pending-request
// tools provide that boundary; no general runtime-request/approval endpoint is used.
export function validateAnswers(questions: InputQuestion[], answers: unknown) {
  if (!isRecord(answers)) throw new Error("Choose an answer for this request.");
  if (Object.keys(answers).some((id) => !questions.some((q: { id: string }) => q.id === id)))
    throw new Error("The questions changed. Refresh before answering.");
  const result: Record<string, string | string[]> = Object.create(null);
  for (const question of questions) {
    const answer = answers[question.id];
    if (answer === undefined && question.required === false) continue;
    const options = question.options.map((option) => option.value ?? option.label);
    const optionSet = new Set(options);
    const valid = Array.isArray(answer)
      ? question.multiSelect &&
        answer.length > 0 &&
        new Set(answer).size === answer.length &&
        answer.every((value) => typeof value === "string" && optionSet.has(value))
      : typeof answer === "string" &&
        answer.length <= 24000 &&
        (optionSet.has(answer) ||
          (question.allowCustomAnswer !== false &&
            (answer.trim().length > 0 ||
              question.initialAnswer !== undefined ||
              question.required === false)));
    if (
      !valid ||
      !(
        typeof answer === "string" ||
        (Array.isArray(answer) &&
          answer.every((value): value is string => typeof value === "string"))
      )
    )
      throw new Error(
        "Answer the current questions using their available choices or allowed text.",
      );
    result[question.id] = answer;
  }
  return result;
}

function checkedQuestions(data: unknown, requestId: string): InputQuestion[] {
  if (
    !isRecord(data) ||
    data.requestId !== requestId ||
    !Array.isArray(data.questions) ||
    !data.questions.length ||
    data.questions.length > 100
  )
    throw new Error("T3 returned a question that could not be verified.");
  const ids = new Set<string>();
  for (const question of data.questions) {
    if (
      !isRecord(question) ||
      typeof question.id !== "string" ||
      !question.id ||
      ids.has(question.id) ||
      typeof question.question !== "string" ||
      typeof question.header !== "string" ||
      ["multiSelect", "allowCustomAnswer", "required"].some(
        (key) => question[key] != null && typeof question[key] !== "boolean",
      ) ||
      (question.initialAnswer != null && typeof question.initialAnswer !== "string") ||
      !Array.isArray(question.options) ||
      question.options.some(
        (option) =>
          !isRecord(option) ||
          typeof option.label !== "string" ||
          (option.description != null && typeof option.description !== "string") ||
          (option.value != null && typeof option.value !== "string"),
      )
    )
      throw new Error("T3 returned a question that could not be verified.");
    ids.add(question.id);
  }
  // Retain provider question metadata, choice values and defaults from the supported RPC contract.
  return data.questions as InputQuestion[];
}

export class PendingInputs {
  store: Store;
  t3: T3;
  notify: () => void;
  polling: Promise<void> | null;
  responding = new Map<
    string,
    { promise: ReturnType<PendingInputs["send"]>; fingerprint: string }
  >();
  verified: boolean;
  private nativeThreads = new Map<string, string>();
  private nativeAttention = { environmentId: "", threads: new Set<string>() };
  private nativeQuestions?: ResolveNativeQuestions;
  checked = new Map<string, number>();
  private targetCache?: {
    revision: number;
    environmentId: string;
    credentialId: string | undefined;
    values: QuestionTarget[];
  };

  constructor(store: Store, t3: T3, notify = () => {}, nativeQuestions?: ResolveNativeQuestions) {
    this.store = store;
    this.t3 = t3;
    this.notify = notify;
    this.nativeQuestions = nativeQuestions;
    this.polling = null;
    this.responding = new Map();
    this.verified = false;
    this.checked = new Map();
  }
  environment() {
    return this.t3.connection()?.environmentId;
  }
  targets() {
    const connection = this.t3.connection();
    if (!connection) return [];
    const revision = this.store.taskReadRevision;
    if (
      revision !== undefined &&
      this.targetCache?.revision === revision &&
      this.targetCache.environmentId === connection.environmentId &&
      this.targetCache.credentialId === connection.credentialId
    )
      return this.targetCache.values;
    // Legacy message provenance is only needed for work without an environment binding.
    // Read IDs once, not every transcript body followed by a scan for every work row.
    let messageWorkIds: Set<string> | undefined;
    const messageProvesEnvironment = (workId: string) => {
      messageWorkIds ??= new Set(
        this.store
          .statement(
            "SELECT DISTINCT m.work_id FROM messages m JOIN settings s ON s.key='message-environment:' || m.id WHERE m.work_id IS NOT NULL AND json_extract(s.value,'$')=?",
          )
          .all(connection.environmentId)
          .map((row) => String(row.work_id)),
      );
      return messageWorkIds.has(workId);
    };
    const coordinators = new Map<string, CoordinatorRow>();
    for (const coordinator of this.store.all("coordinators"))
      if (!coordinators.has(coordinator.id)) coordinators.set(coordinator.id, coordinator);
    const targets = new Map<string, QuestionTarget>();
    const activeThreads = new Set<string>();
    for (const work of this.store
      .statement("SELECT id, status, credential_id, coordinator_id FROM work")
      .all() as Pick<WorkRow, "id" | "status" | "credential_id" | "coordinator_id">[]) {
      const active = !inactiveWorkStatuses.has(work.status);
      const addTarget = (target: QuestionTarget) => {
        // Historical owners must not slow polling for a thread with current work.
        const previous = targets.get(target.threadId);
        if (
          !activeThreads.has(target.threadId) ||
          (target.liveUntil > 0 && target.liveUntil >= (previous?.liveUntil ?? 0))
        )
          targets.set(target.threadId, target);
        if (target.liveUntil > 0) activeThreads.add(target.threadId);
      };
      const environment = this.store.get(`work-environment:${work.id}`);
      const proven = environment
        ? environment === connection.environmentId
        : work.credential_id === connection.credentialId || messageProvesEnvironment(work.id);
      const coordinator = coordinators.get(work.coordinator_id);
      if (proven && coordinator?.thread_id)
        addTarget({
          threadId: coordinator.thread_id,
          projectId: coordinator.project_id,
          title: "Tot conversation",
          workId: work.id,
          liveUntil: active ? Infinity : 0,
        });
      for (const worker of this.store.get(`workers:${work.id}`, []))
        if (
          worker.threadId &&
          worker.environmentId === connection.environmentId &&
          workerEnvironment(this.store, work.id) === connection.environmentId
        )
          addTarget({
            threadId: worker.threadId,
            projectId: worker.projectId,
            title: worker.title ?? "Project work",
            workId: work.id,
            // An unfinished task keeps a finished worker's thread on the slow check: its run can
            // no longer ask, and a task waiting on old workers must not poll every pass forever.
            liveUntil: active ? workerLiveUntil(worker) : 0,
          });
    }
    const values = [...targets.values()];
    if (revision !== undefined)
      this.targetCache = {
        revision,
        environmentId: connection.environmentId,
        credentialId: connection.credentialId,
        values,
      };
    return values;
  }
  private recordsCache?: { revision: number; values: PendingInputRecord[] };
  /** Parsed once per store change; polling reads it for every target thread. Treat it as read-only. */
  records(): readonly PendingInputRecord[] {
    const revision = this.store.readRevision;
    if (this.recordsCache?.revision !== revision)
      this.recordsCache = { revision, values: this.store.get("pending-input-records", []) };
    return this.recordsCache.values;
  }
  save(record: PendingInputRecord) {
    const records = [...this.records()];
    const index = records.findIndex((r) => r.key === record.key);
    if (index < 0) records.push(record);
    else records[index] = record;
    this.store.set("pending-input-records", records);
  }
  view() {
    const environmentId = this.environment();
    const tracked = new Set(this.targets().map((t) => t.threadId));
    return this.records()
      .filter(
        (r): r is PendingInputRecord & { status: "pending" | "unverified" } =>
          Boolean(r.requestId) &&
          r.environmentId === environmentId &&
          (r.nativeRunId ? this.nativeThreads.get(r.threadId) === environmentId : tracked.has(r.threadId)) &&
          ["pending", "unverified"].includes(r.status),
      )
      .map((r) => ({
        ...r,
        ...(this.responding.has(r.key) ? { responding: true } : {}),
        status: this.verified || r.nativeRunId ? r.status : "unverified",
        error: this.verified || r.nativeRunId ? r.error : "Checking whether this question is still open…",
      }));
  }
  async verifyTarget(target: QuestionTarget, environmentId: string | undefined) {
    if (
      this.environment() !== environmentId ||
      !this.targets().some(
        (t) => t.threadId === target.threadId && t.projectId === target.projectId,
      )
    )
      throw new Error("This question belongs to a different connection or assignment.");
    const { thread } = await this.t3.call("t3_thread_read", {
      threadId: target.threadId,
      limit: 1,
      maxCharsPerItem: 1,
      runLimit: 1,
    });
    const project =
      this.t3.catalog()?.projects.find((p) => p.id === thread.projectId) ??
      this.store
        .all("coordinators")
        .filter(
          (c) =>
            this.store.get(`coordinator-environment:${c.id}`) === environmentId &&
            c.thread_id === target.threadId &&
            c.project_id === thread.projectId,
        )
        .map((c) => ({ id: c.project_id, title: "Tot coordinator" }))[0];
    if (
      !project ||
      (target.projectId &&
        target.projectId !== "__workspace__" &&
        target.projectId !== thread.projectId)
    )
      throw new Error("This thread is outside the current project assignment.");
    return { title: thread.title, projectId: project.id, projectTitle: project.title };
  }
  refresh() {
    this.polling ??= this.poll().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }
  observeNativeQuestions(environmentId: string, threads: Iterable<string>) {
    if (this.environment() === environmentId)
      this.nativeAttention = { environmentId, threads: new Set(threads) };
  }
  async refreshThread(threadId: string) {
    await this.poll(threadId);
    return this.view().filter((request) => request.threadId === threadId);
  }
  async poll(onlyThread?: string) {
    const environmentId = this.environment();
    if (!environmentId) return;
    const before = JSON.stringify(this.view());
    const tracked = new Map(this.targets().map((target) => [target.threadId, target]));
    const nativeThreads = new Set([
      ...[...this.nativeThreads].filter(([, env]) => env === environmentId).map(([thread]) => thread),
      ...this.records().filter((record) =>
        record.environmentId === environmentId && record.nativeRunId &&
        (record.status === "pending" || record.status === "unverified"),
      ).map((record) => record.threadId),
    ]);
    const attention = this.nativeAttention.environmentId === environmentId
      ? this.nativeAttention.threads
      : new Set<string>();
    const threadIds = onlyThread
      ? [onlyThread]
      : new Set([...tracked.keys(), ...nativeThreads, ...attention]);
    // Includes terminal runs: message-mode questions can outlive the provider turn.
    for (const threadId of threadIds) {
      if (this.environment() !== environmentId) return;
      const target = tracked.get(threadId);
      const observed = this.records().filter(
        (record) => record.environmentId === environmentId && record.threadId === threadId,
      );
      const save = (record: PendingInputRecord) => {
        const previous = observed.find((row) => row.key === record.key);
        const current = this.records().find((row) => row.key === record.key);
        if (this.responding.has(record.key) || digest(current ?? null) !== digest(previous ?? null))
          return;
        this.save(record);
      };
      const key = `${environmentId}:${threadId}`;
      const open = observed.some((record) => ["pending", "unverified"].includes(record.status));
      if (
        !onlyThread && target && !open && !attention.has(threadId) &&
        !(target.liveUntil > Date.now()) &&
        Date.now() - (this.checked.get(key) ?? 0) < 120000
      )
        continue;
      this.checked.set(key, Date.now());
      try {
        const native = !target || nativeThreads.has(threadId) || attention.has(threadId)
          ? await this.nativeQuestions?.(environmentId, threadId)
          : null;
        if (this.environment() !== environmentId) return;
        if (native?.requestIds.length) this.nativeThreads.set(threadId, environmentId);
        const requestIds = native?.requestIds ?? (target && !nativeThreads.has(threadId)
          ? (await this.t3.call("t3_pending_request_list", { threadId })).requestIds
          : []);
        if (!Array.isArray(requestIds) || requestIds.some((id) => typeof id !== "string"))
          throw new Error("T3 could not verify pending questions.");
        const origin = requestIds.length
          ? native ?? (target && await this.verifyTarget(target, environmentId))
          : undefined;
        // Each save read-modify-writes the shared records array, so these reads stay in order.
        for (const requestId of requestIds) {
          if (!origin) throw new Error("The pending question origin is unavailable.");
          const key = digest([environmentId, threadId, requestId]);
          const old = observed.find((record) => record.key === key);
          if (old?.status === "answered" || this.responding.has(key)) continue;
          try {
            const questions = checkedQuestions(
              // eslint-disable-next-line react-doctor/async-await-in-loop -- pending-input records are updated one request at a time
              await this.t3.call("t3_pending_request_read", {
                threadId,
                requestId,
              }),
              requestId,
            );
            if (this.environment() !== environmentId) return;
            save({
              ...old,
              key,
              environmentId,
              threadId,
              requestId,
              title: origin.title,
              projectId: origin.projectId,
              projectTitle: origin.projectTitle,
              nativeRunId: native?.runId,
              questions,
              schemaHash: digest(questions),
              status: "pending",
              error: null,
              firstSeenAt: old?.firstSeenAt ?? stamp(),
            });
          } catch (error) {
            if (this.environment() !== environmentId) return;
            save({
              ...old,
              key,
              environmentId,
              threadId,
              requestId,
              title: origin.title,
              projectId: origin.projectId,
              projectTitle: origin.projectTitle,
              nativeRunId: native?.runId,
              questions: old?.questions ?? [],
              status: "unverified",
              error: errorMessage(error),
              firstSeenAt: old?.firstSeenAt ?? stamp(),
            });
          }
        }
        if (this.environment() !== environmentId) return;
        const openStatus = new Set(["pending", "unverified"]);
        if (!native?.requestIds.length) this.nativeThreads.delete(threadId);
        const requestIdSet = new Set(requestIds);
        for (const old of this.records().filter(
          (r) =>
            r.environmentId === environmentId &&
            r.threadId === threadId &&
            openStatus.has(r.status),
        ))
          if (!requestIdSet.has(old.requestId ?? ""))
            save({ ...old, status: "resolved", error: null, resolvedAt: stamp() });
      } catch (error) {
        if (this.environment() !== environmentId) return;
        // A failed list is not a question. T3 only has pending input when list returns request ids.
        const existing = this.records().filter(
          (r): r is PendingInputRecord & { status: "pending" | "unverified" } =>
            Boolean(r.requestId) &&
            r.environmentId === environmentId &&
            r.threadId === threadId &&
            ["pending", "unverified"].includes(r.status),
        );
        for (const record of existing)
          save({ ...record, status: "unverified", error: errorMessage(error) });
      }
    }
    if (!onlyThread) this.verified = true;
    if (JSON.stringify(this.view()) !== before) this.notify();
  }
  respond(input: PendingAnswerInput) {
    if (typeof input.key !== "string" || typeof input.schemaHash !== "string")
      throw new Error("Refresh the question before answering.");
    const fingerprint = digest([input.schemaHash, input.answers]);
    const existing = this.responding.get(input.key);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new Error("An earlier answer is still being confirmed.");
      return existing.promise;
    }
    const promise = this.send(input).finally(() => {
      this.responding.delete(input.key);
      this.notify();
    });
    this.responding.set(input.key, { promise, fingerprint });
    this.notify();
    return promise;
  }
  async send({ key, schemaHash, answers }: PendingAnswerInput) {
    const record = this.records().find((r) => r.key === key);
    const environmentId = this.environment();
    const target = record && this.targets().find((t) => t.threadId === record.threadId);
    if (!record || !environmentId || (!target && !record.nativeRunId) ||
        record.environmentId !== environmentId || !record.requestId)
      throw new Error("This question no longer belongs to the current assignment.");
    if (record.status === "answered") {
      const attempt = this.store.get(`pending-input-attempt:${key}`);
      if (
        !attempt ||
        attempt.schemaHash !== schemaHash ||
        digest(attempt.answers) !== digest(validateAnswers(record.questions, answers))
      )
        throw new Error("A different answer was already confirmed for this question.");
      return { status: "answered", sequence: record.sequence };
    }
    if (record.status === "resolved") return { status: "resolved" };
    const args = { threadId: record.threadId, requestId: record.requestId };
    const verifyNative = async () => {
      const current = await this.nativeQuestions?.(environmentId, record.threadId);
      if (current?.runId !== record.nativeRunId || current?.projectId !== record.projectId ||
          !current?.requestIds.includes(args.requestId))
        throw new Error("This worker question is no longer open on its authorized run. Check status.");
    };
    if (record.nativeRunId) {
      await verifyNative();
    } else {
      if (!target) throw new Error("This question no longer belongs to the current assignment.");
      await this.verifyTarget(target, environmentId);
      const listed = await this.t3.call("t3_pending_request_list", { threadId: args.threadId });
      if (!listed.requestIds?.includes(args.requestId)) {
        this.save({ ...record, status: "resolved", resolvedAt: stamp() });
        this.notify();
        return { status: "resolved" };
      }
    }
    const questions = checkedQuestions(
      await this.t3.call("t3_pending_request_read", args),
      args.requestId,
    );
    if (digest(questions) !== schemaHash || schemaHash !== record.schemaHash) {
      await this.refreshThread(record.threadId);
      throw new Error("The questions changed. Review the current version before sending.");
    }
    const validated = validateAnswers(questions, answers);
    const previous = this.store.get(`pending-input-attempt:${key}`);
    if (previous && ["sending", "unconfirmed"].includes(previous.status))
      throw new Error(
        "An earlier answer is not confirmed. Its native request must be reconciled before another answer can be sent.",
      );
    // Recheck ownership after asynchronous reads, immediately before the write.
    if (record.nativeRunId) await verifyNative();
    if (
      this.environment() !== environmentId ||
      (!record.nativeRunId && !this.targets().some(
        (t) => t.threadId === record.threadId && t.projectId === target?.projectId,
      ))
    )
      throw new Error("The connection or assignment changed. Your answer was not sent.");
    this.store.set(`pending-input-attempt:${key}`, {
      answers: validated,
      schemaHash,
      status: "sending",
      startedAt: stamp(),
    });
    try {
      const result = await this.t3.call("t3_pending_request_respond", {
        ...args,
        answers: validated,
      });
      if (!Number.isSafeInteger(result.sequence))
        throw new Error("T3 did not confirm the answer. Check its current status before retrying.");
      this.store.set(`pending-input-attempt:${key}`, {
        answers: validated,
        schemaHash,
        status: "answered",
        sequence: result.sequence,
        confirmedAt: stamp(),
      });
      this.save({
        ...record,
        status: "answered",
        sequence: result.sequence,
        resolvedAt: stamp(),
        error: null,
      });
      this.notify();
      return { status: "answered", sequence: result.sequence };
    } catch (error) {
      this.store.set(`pending-input-attempt:${key}`, {
        answers: validated,
        schemaHash,
        status: "unconfirmed",
        error: errorMessage(error),
        updatedAt: stamp(),
      });
      this.save({
        ...record,
        status: "unverified",
        error: "Answer not confirmed. Check the current question before retrying.",
      });
      this.notify();
      throw error;
    }
  }
}

export class PendingInputConnections {
  store: Store;
  roles: Connections;
  notify: (() => void) | undefined;
  private byClient = new Map<T3, PendingInputs>();
  private nativeQuestions?: ResolveNativeQuestions;

  constructor(store: Store, roles: Connections, notify: (() => void) | undefined, nativeQuestions?: ResolveNativeQuestions) {
    this.store = store;
    this.roles = roles;
    this.notify = notify;
    this.nativeQuestions = nativeQuestions;
  }
  /** The primary worker, the managed runtime and every additional worker environment. */
  get inputs() {
    const clients = this.roles.clients();
    const activeClients = new Set(clients);
    for (const client of this.byClient.keys())
      if (!activeClients.has(client)) this.byClient.delete(client);
    return clients.map((client) => {
      let input = this.byClient.get(client);
      if (!input)
        this.byClient.set(client, (input = new PendingInputs(this.store, client, this.notify, this.nativeQuestions)));
      return input;
    });
  }
  view() {
    return this.inputs.flatMap((input) => input.view());
  }
  /** Every environment refreshes; one unreachable computer does not hide another's questions. */
  async refresh() {
    const results = await Promise.allSettled(this.inputs.map((input) => input.refresh()));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
  observeNativeQuestions(environmentId: string, threads: Iterable<string>) {
    this.inputs.find((item) => item.environment() === environmentId)
      ?.observeNativeQuestions(environmentId, threads);
  }
  refreshThread(environmentId: string, threadId: string) {
    const input = this.inputs.find((item) => item.environment() === environmentId);
    if (!input) throw new Error("This worker computer is no longer connected.");
    return input.refreshThread(threadId);
  }
  respond(input: PendingAnswerInput) {
    const record = this.store
      .get("pending-input-records", [])
      .find((record) => record.key === input.key);
    const target =
      record && this.inputs.find((item) => item.environment() === record.environmentId);
    if (!target) throw new Error("This pending question has no authorized environment.");
    return target.respond(input);
  }
}

/** A slow worker computer must not make the connected Tot host appear offline. */
export function readPendingInputCollection(source: Pick<PendingInputConnections, "view" | "refresh">) {
  void Promise.resolve().then(() => source.refresh()).catch(() => {});
  return { requests: source.view() };
}
