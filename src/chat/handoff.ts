import type { ChatHandoffRecord, ChatProviderSession, InputReceipt } from "../shared/settings.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { ChatCommand } from "./contracts.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import { errorMessage, isRecord, objectJson } from "../shared/json.ts";
import { randomUUID, createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { automaticLauncher } from "../provider/executable-policy.ts";
import { installedCodex } from "../provider/runtime.ts";
import { tokenizeCliArgs } from "../provider/launch-args.ts";
import { RuntimeTransition } from "../runtime-transition.ts";
import { providerInstructions } from "../provider/instructions.ts";
import type { Connections } from "../connections.ts";
import type { ProviderCoordinator } from "../provider/coordinator.ts";
import type { Store } from "../store.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { TotChatRuntime } from "./runtime.ts";

const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class TotChatHandoff {
  store: Store;
  roles: Connections;
  native: ProviderCoordinator;
  chat: T3ChatCoordinator;
  runtime: TotChatRuntime;
  notify: (topics?: string[]) => void;
  activating = false;

  constructor(
    store: Store,
    roles: Connections,
    native: ProviderCoordinator,
    chat: T3ChatCoordinator,
    runtime: TotChatRuntime,
    notify: (topics?: string[]) => void,
  ) {
    this.store = store;
    this.roles = roles;
    this.native = native;
    this.chat = chat;
    this.runtime = runtime;
    this.notify = notify;
  }
  async setup() {
    const installed = await this.runtime.install();
    await this.chat.rpc.provisionAuthorization();
    if (this.store.get("chat-config") && this.store.get("chat-selection"))
      return { installed, catalog: await this.chat.discover() };
    const config = this.native.configuration(),
      selected = this.store.get("provider-selection");
    if (config && selected) {
      if (this.native.stream?.view().authenticated) {
        const profile = await this.native.stream.providerProfile(
          this.store.get("selection")?.providerId,
        );
        const home = profile.homePath || join(homedir(), ".codex");
        if (
          profile.shadowHome ||
          profile.environmentOverrides ||
          (profile.binaryPath.includes("/")
            ? installedCodex(profile.binaryPath) !== config.executable
            : profile.binaryPath !== "codex" || profile.providerVersion !== config.version) ||
          realpathSync(home) !== config.home ||
          hash(tokenizeCliArgs(profile.launchArgs)) !== hash(config.launchArgv) ||
          hash(profile.customModels) !== hash(config.customModels)
        )
          throw new Error(
            "The public worker CLI profile differs from the explicitly saved Tot execution profile. Preserve the exact selection and reconcile these settings before migration.",
          );
        this.store.set("chat-profile-source", {
          environmentId: profile.environmentId,
          providerInstanceId: profile.providerInstanceId,
          version: profile.providerVersion,
          executableSha256: config.executableSha256,
          home: config.home,
          launchArgv: config.launchArgv,
          customModels: profile.customModels,
          observedAt: now(),
          source: "normal-T3-public-settings",
        });
      }
      await this.chat.rpc.request("server.refreshProviders", {
        instanceId: this.store.get("selection")?.providerId,
        fresh: true,
      });
      const launchArgs = config.launchArgv
        .map((arg: string) => `'${arg.replaceAll("'", "'\\''")}'`)
        .join(" ");
      const providerId = this.store.get("selection")?.providerId;
      if (!providerId || this.store.get("selection")?.providerId !== "codex")
        throw new Error(
          "Choose the exact coordinator provider in Tot Chat settings. No provider instance was substituted.",
        );
      if (!this.store.get("chat-config"))
        await this.chat.rpc.request(
          "server.updateSettings",
          {
            // Keep the native default and any existing user/project opt-outs.
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: providerId,
              instance: {
                driver: "codex",
                enabled: true,
                config: {
                  setupMode: "existing",
                  binaryPath:
                    config.source.settingsMode === "implicit-default"
                      ? automaticLauncher("codex")
                      : config.executable,
                  homePath: config.home,
                  shadowHomePath: "",
                  launchArgs,
                  customModels: config.customModels,
                },
              },
            },
          },
          { mutation: true },
        );
      this.store.set("chat-config", {
        providerId,
        source: "existing-Tot-authorized-CLI-profile",
        executableSha256: config.executableSha256,
        home: config.home,
        upstreamCommit: installed.upstreamCommit,
      });
      this.store.set("chat-access-ceiling", selected.runtimeMode);
      await this.chat.select({
        providerId,
        modelId: selected.modelId,
        options: {
          ...(selected.effort === undefined ? {} : { reasoningEffort: selected.effort }),
          serviceTier: selected.serviceTier,
        },
        runtimeMode: selected.runtimeMode,
      });
    }
    return { installed, catalog: await this.chat.discover() };
  }
  async prepare() {
    const existing = this.store.get("chat-handoff");
    if (existing && ["prepared", "acknowledged", "activation-blocked"].includes(existing.phase))
      return existing;
    if (existing && ["creating", "creation-uncertain"].includes(existing.phase))
      return this.finishPrepared(existing);
    if (this.chat.active()) throw new Error("Tot Chat already owns the conversation.");
    const native = this.native.active() ? this.native.session() : null;
    if (
      native &&
      (native.activeInputId ||
        native.activeTurnId ||
        native.state !== "idle" ||
        this.native.pending().length)
    )
      throw new Error(
        "The current Tot conversation must reach an idle decision-free boundary before preparing migration.",
      );
    const selection = this.store.get("chat-selection");
    if (
      !selection?.environmentId ||
      selection.environmentId !== this.chat.rpc.runtime().environmentId
    )
      throw new Error("Choose Tot Chat’s own exact provider/model/options first.");
    const catalog = await this.chat.discover();
    if (
      !catalog.providers.some(
        (provider) =>
          provider.instanceId === selection.providerId &&
          provider.enabled &&
          provider.models.some((model) => model.slug === selection.modelId),
      )
    )
      throw new Error("The exact Tot Chat provider/model is not in its own configured catalog.");
    if (
      native &&
      (selection.providerId !== this.store.get("selection")?.providerId ||
        selection.modelId !== native.selection.modelId ||
        selection.runtimeMode !== native.selection.runtimeMode)
    )
      throw new Error(
        "Resolve the exact source/target provider, model and access before importing its native conversation. No substitution occurred.",
      );
    const projects = await this.chat.rpc.projectSnapshot();
    const runtime = this.chat.rpc.runtime();
    let project = projects.find((project) => project.workspaceRoot === runtime.workspace);
    if (!project) {
      const previous = this.store.get("chat-project-create");
      if (previous)
        throw new Error(
          "The exact owned workspace creation is not in the public project snapshot. Reconcile its saved command before retrying.",
        );
      const command: Extract<ChatMethods["projects.mutate"]["input"], { type: "project.create" }> =
        {
          type: "project.create",
          commandId: `tot-chat-project:${runtime.environmentId}`,
          projectId: `tot-chat-project:${runtime.environmentId}`,
          title: "Tot Chat",
          workspaceRoot: runtime.workspace,
        };
      this.store.set("chat-project-create", {
        ...command,
        environmentId: runtime.environmentId,
        phase: "dispatching",
      });
      try {
        project = await this.chat.rpc.request("projects.mutate", command, { mutation: true });
        if (project.id !== command.projectId || project.workspaceRoot !== runtime.workspace)
          throw new Error("The owned project acknowledgement changed identity.");
        this.store.set("chat-project-create", {
          ...command,
          environmentId: runtime.environmentId,
          phase: "accepted",
          acknowledgedAt: now(),
        });
      } catch (error) {
        this.store.set("chat-project-create", { ...command, phase: "uncertain" });
        throw error;
      }
    }

    if (
      !selection.runtimeMode ||
      !["approval-required", "auto-accept-edits", "auto", "full-access"].includes(
        selection.runtimeMode,
      )
    )
      throw new Error("Choose the exact saved runtime mode before migration.");
    const scratch = { projectId: project.id };
    const epoch = randomUUID(),
      sessionId = randomUUID(),
      threadId = `tot-chat:${sessionId}`,
      commandId = `tot-chat-create:${epoch}`;
    const record: ChatHandoffRecord = {
      epoch,
      phase: "creating",
      createdAt: now(),
      from: native
        ? {
            backend: "tot-provider",
            sessionId: native.id,
            nativeThreadId: native.nativeThreadId,
            coordinatorId: `tot-provider:${native.id}`,
          }
        : { backend: this.store.get("coordinator-backend", "legacy-t3") },
      to: {
        backend: "tot-t3",
        sessionId,
        coordinatorId: `tot-t3:${sessionId}`,
        environmentId: selection.environmentId,
        projectId: scratch.projectId,
        threadId,
      },
      commandId,
      selectionHash: hash(selection),
      workIds: this.store.all("work").map((work) => work.id),
      sourceAck: null,
    };
    if (
      !native &&
      this.store
        .all("work")
        .some(
          (work) =>
            work.run_id &&
            !["completed", "cancelled", "interrupted", "rolled_back"].includes(work.status),
        )
    )
      throw new Error(
        "Retain and acknowledge the current source before preparing a different backend.",
      );
    if (existing) this.store.set(`chat-handoff:${existing.epoch}`, existing);
    this.store.set("chat-handoff", record);
    const command: Extract<ChatCommand, { type: "thread.create" }> = {
      type: "thread.create",
      commandId,
      threadId,
      projectId: scratch.projectId,
      title: `${providerInstructions(this.store).name}, your Tot Bot`,
      modelSelection: this.chat.modelSelection(selection),
      runtimeMode: selection.runtimeMode as Extract<
        ChatCommand,
        { type: "thread.create" }
      >["runtimeMode"],
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    };
    if (native) {
      if (!native.nativeThreadId)
        throw new Error("The exact native thread is unavailable for import.");
      command.importedNativeThread = {
        ref: { driver: "codex", nativeId: native.nativeThreadId, strength: "strong" },
      };
    }
    try {
      await this.chat.command(command);
    } catch (error) {
      this.store.set("chat-handoff", {
        ...record,
        phase: "creation-uncertain",
        error: errorMessage(error),
      });
      throw error;
    }
    return this.finishPrepared(record);
  }
  async finishPrepared(record: ChatHandoffRecord) {
    const { threadId, projectId, sessionId } = record.to;
    const selection = this.store.get("chat-selection");
    if (
      !selection?.environmentId ||
      hash(selection) !== record.selectionHash ||
      this.chat.rpc.runtime().environmentId !== record.to.environmentId
    )
      throw new Error("The exact prepared target selection or environment changed.");
    const nativeThreadId = record.from.nativeThreadId ?? null;
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId,
    });
    if (
      projection.thread.id !== threadId ||
      projection.thread.projectId !== projectId ||
      hash(projection.thread.modelSelection) !== hash(this.chat.modelSelection(selection)) ||
      projection.thread.runtimeMode !== selection.runtimeMode ||
      (nativeThreadId &&
        !projection.providerThreads.some(
          (provider) =>
            provider.nativeThreadRef?.nativeId === nativeThreadId &&
            provider.nativeThreadRef?.strength === "strong" &&
            provider.providerInstanceId === selection.providerId,
        ))
    )
      throw new Error(
        "The T3 backend has not confirmed the exact imported conversation. Preserve the creation command and native source; reconcile this same target.",
      );
    if (
      projection.runs.some((run) => !terminalStatus(run.status)) ||
      projection.runtimeRequests.some((request: { status: string }) => request.status === "pending")
    )
      throw new Error("The prepared target has active work or decisions.");
    const policy = providerInstructions(this.store);
    const session: ChatProviderSession = {
      id: sessionId,
      backend: "tot-t3",
      epoch: record.epoch,
      environmentId: selection.environmentId,
      threadId,
      projectId,
      selection,
      state: "prepared",
      activeInputId: null,
      activeRunId: null,
      importedNativeThreadId: nativeThreadId,
      instructionHash: policy.hash,
      instructionVersion: policy.version,
      createdAt: record.createdAt,
      updatedAt: now(),
    };
    this.chat.saveSession(session);
    const prepared = {
      ...record,
      phase: nativeThreadId ? "prepared" : "acknowledged",
      targetAck: {
        environmentId: session.environmentId,
        threadId,
        importedNativeThreadId: nativeThreadId,
        selection: projection.thread.modelSelection,
        runtimeMode: projection.thread.runtimeMode,
        instructionHash: policy.hash,
        at: now(),
      },
      sourceAck: nativeThreadId ? null : { kind: "fresh-install-no-prior-execution", at: now() },
    };
    this.store.set("chat-handoff", prepared);
    this.notify(["connection"]);
    return prepared;
  }
  requestAcknowledgement({ epoch }: { epoch: string }) {
    const record = this.store.get("chat-handoff");
    if (!record || record.epoch !== epoch || record.phase !== "prepared")
      throw new Error("Prepare the exact Tot Chat target first.");
    this.store.set("chat-handoff", { ...record, userRequestedAt: now() });
    this.notify(["connection"]);
    return this.view();
  }
  async acknowledgeIdle({
    epoch,
    ownerThreadId,
    authorization,
  }: {
    epoch: string;
    ownerThreadId: string;
    authorization: string;
  }) {
    const record = this.store.get("chat-handoff"),
      session = this.native.session();
    if (
      !record ||
      record.epoch !== epoch ||
      record.phase !== "prepared" ||
      record.from.backend !== "tot-provider" ||
      record.from.sessionId !== session?.id ||
      !ownerThreadId ||
      authorization !== "user-authorized-offline-source-handoff"
    )
      throw new Error(
        "Choose the exact prepared source and explicit shutdown handoff authorization.",
      );
    this.assertNoUncertainty();
    if (
      !session?.nativeThreadId ||
      session.state !== "idle" ||
      session.activeInputId ||
      session.activeTurnId ||
      session.nativeChildGate ||
      session.creationUncertain
    )
      throw new Error("The original source is not idle and verified.");
    const row = this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key LIKE 'provider-input:%' AND json_extract(value,'$.sessionId')=? ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 1",
      )
      .get(session.id);
    const input = row ? (JSON.parse(String(row.value)) as InputReceipt) : null;
    if (!input || input.phase !== "terminal" || !input.nativeTurnId)
      throw new Error("The exact last accepted source input is not terminal.");
    const client = await this.native.transport(session);
    try {
      const { thread } = await client.request("thread/read", {
        threadId: session.nativeThreadId,
        includeTurns: true,
      });
      const latest = thread?.turns?.at(-1);
      if (
        thread?.id !== session.nativeThreadId ||
        latest?.id !== input.nativeTurnId ||
        !["completed", "failed", "interrupted"].includes(latest.status) ||
        thread.turns.some((turn: { status: string }) => turn.status === "inProgress")
      )
        throw new Error("The public native source did not confirm the exact idle terminal cursor.");
      for (const work of this.store.all("work"))
        if (this.store.get(`work-source:${work.id}`)?.sessionId === session.id)
          for (const worker of this.store.get(`workers:${work.id}`, [])) {
            if (worker.environmentId !== this.roles.worker.connection()?.environmentId)
              throw new Error("An accepted child belongs to a different worker environment.");
            // eslint-disable-next-line react-doctor/async-await-in-loop -- accepted children are confirmed in order and the handoff stops at the first unsettled child
            const data = await this.roles.worker.call("t3_thread_read", {
              threadId: worker.threadId,
              limit: 1,
              runLimit: 50,
              maxCharsPerItem: 1,
            });
            const run = data.recentRuns?.find((run) => run.runId === worker.runId);
            if (
              data.thread.projectId !== worker.projectId ||
              data.thread.activeRunId ||
              data.thread.pendingRequestCount ||
              !run ||
              !terminalStatus(run.status)
            )
              throw new Error("An accepted child is not terminal and decision-free.");
          }
      if (this.native.session()?.activeInputId || this.native.session()?.state !== "idle")
        throw new Error("The source advanced during its handoff acknowledgement.");
      const sourceAck = {
        ...record.from,
        kind: "app-owned-idle-source-shutdown",
        ownerThreadId,
        authorization,
        inputId: input.id,
        workId: input.workId,
        runId: `tot-provider:${session.id}:turn:${input.nativeTurnId}`,
        nativeTurnId: input.nativeTurnId,
        guidanceHash: this.guidanceHash(session.id),
        acknowledgedAt: now(),
      };
      this.store.set("chat-handoff", {
        ...record,
        phase: "acknowledged",
        userRequestedAt: now(),
        sourceAck,
      });
      return { epoch, sourceAck };
    } finally {
      client.close();
    }
  }
  async acknowledge({ epoch, ...binding }: CoordinatorBinding & { epoch: string }) {
    const record = this.store.get("chat-handoff");
    if (!record || record.epoch !== epoch || record.phase !== "prepared" || !record.userRequestedAt)
      throw new Error("Choose the exact pending Tot Chat migration.");
    const authority = this.native.source(binding);
    const verified = await authority.verify();
    const session = this.native.session();
    if (
      !session ||
      record.from.backend !== "tot-provider" ||
      record.from.sessionId !== session.id ||
      record.from.nativeThreadId !== session.nativeThreadId
    )
      throw new Error("The original Tot provider session changed.");
    authority.assertCurrent();
    const sourceAck = {
      ...record.from,
      workId: binding.workId,
      runId: binding.coordinatorRunId,
      inputId: session.activeInputId,
      guidanceHash: this.guidanceHash(session.id),
      provenance: verified.provenance,
      acknowledgedAt: now(),
    };
    this.store.set("chat-handoff", { ...record, phase: "acknowledged", sourceAck });
    this.notify(["connection"]);
    return {
      epoch,
      acknowledged: true,
      next: "The source finishes this genuine turn and accepted children; app activation then revalidates its exact terminal boundary.",
    };
  }
  assertNoUncertainty() {
    const rows = this.store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key LIKE 'stop:%' OR key LIKE 'project-route:%' OR key LIKE 'provider-input:%' OR key LIKE 'provider-guidance:%' OR key LIKE 'chat-steer:%' OR key LIKE 'chat-decision:%' OR key LIKE 'pending-input-attempt:%' UNION ALL SELECT key,value FROM worker_wakes",
      )
      .all();
    for (const row of rows) {
      const value: unknown = JSON.parse(String(row.value));
      if (typeof row.key !== "string" || !isRecord(value)) continue;
      // Pending worker notifications are retained queue entries, not uncertain sends or user decisions.
      if (row.key.startsWith("worker-wake:") && value?.phase === "pending") continue;
      if (
        row.key.startsWith("stop:")
          ? value && !value.completed
          : ["dispatching", "uncertain", "unconfirmed", "pending", "sending"].includes(
              String(value.phase),
            )
      )
        throw new Error(
          "Preserve and reconcile pending stops, questions, permissions and uncertain deliveries before migration.",
        );
    }
    if (this.native.pending().length || this.chat.pending().length)
      throw new Error("A real provider question or permission is pending.");
  }
  guidanceHash(sessionId: string) {
    return hash(
      this.store.db
        .prepare("SELECT key,value FROM settings WHERE key LIKE 'provider-guidance:%' ORDER BY key")
        .all()
        .filter((row) => {
          const value: unknown = JSON.parse(String(row.value));
          return (
            isRecord(value) &&
            typeof value.workId === "string" &&
            this.store.get(`work-source:${value.workId}`)?.sessionId === sessionId
          );
        }),
    );
  }
  async activate({ epoch, resume = true }: { epoch: string; resume?: boolean }) {
    const record = this.store.get("chat-handoff");
    if (
      !record ||
      record.epoch !== epoch ||
      !["acknowledged", "activation-blocked"].includes(record.phase) ||
      !record.sourceAck
    )
      throw new Error("The exact current source must acknowledge this Tot Chat migration first.");
    this.assertNoUncertainty();
    if (record.from.backend === "tot-provider") {
      const native = this.native.session(record.from.sessionId),
        input = this.store.get(`provider-input:${record.sourceAck.inputId}`);
      if (
        native?.state !== "idle" ||
        native.activeInputId ||
        native.activeTurnId ||
        native.nativeThreadId !== record.from.nativeThreadId ||
        input?.phase !== "terminal" ||
        (input.nativeTurnId &&
          `tot-provider:${native.id}:turn:${input.nativeTurnId}` !== record.sourceAck.runId)
      )
        throw new Error("The acknowledged Tot source turn is not terminal and idle.");
      const latest = this.store.db
        .prepare(
          "SELECT value FROM settings WHERE key LIKE 'provider-input:%' AND json_extract(value,'$.sessionId')=? ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 1",
        )
        .get(native.id);
      const latestInput = latest ? objectJson(String(latest.value)) : null;
      if (!latestInput || latestInput.id !== record.sourceAck.inputId)
        throw new Error(
          "The source advanced after its acknowledgement. Obtain a new exact-source handoff.",
        );
      if (this.guidanceHash(native.id) !== record.sourceAck.guidanceHash)
        throw new Error(
          "Source steering changed after acknowledgement. Preserve it and obtain a new exact-source handoff.",
        );
    }
    const previous = this.store.get("provider-handoff");
    const snapshot = previous?.from?.length
      ? await new RuntimeTransition(this.store, this.roles).quiescent(previous)
      : { sources: [], cursors: [], workers: [], observedAt: now() };
    if (
      snapshot.sources.some(
        (source) =>
          !previous?.sourceAcks.some(
            (ack) => ack.coordinatorId === source.coordinatorId && ack.runId === source.latestRunId,
          ),
      )
    )
      throw new Error("A retained T3 source advanced after its own acknowledgement.");
    const target = this.chat.session(record.to.sessionId);
    if (!target) throw new Error("The exact prepared conversation is no longer available.");
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId: target.threadId,
    });
    if (
      projection.thread.id !== target.threadId ||
      hash(target.selection) !== record.selectionHash ||
      projection.runs.some((run) => !terminalStatus(run.status)) ||
      projection.runtimeRequests.some((request: { status: string }) => request.status === "pending")
    )
      throw new Error("The exact target conversation changed or has active/pending work.");
    this.assertNoUncertainty();
    const sourceAck = record.sourceAck;
    this.store.transaction(() => {
      if (
        !["acknowledged", "activation-blocked"].includes(
          this.store.get("chat-handoff")?.phase ?? "",
        ) ||
        this.store.get("chat-handoff")?.epoch !== epoch
      )
        throw new Error("Migration ownership changed.");
      this.store.set("chat-current-session", target.id);
      this.chat.saveSession({ ...target, state: "idle" });
      const activated = {
        ...record,
        phase: "active",
        snapshot,
        workIds: this.store.all("work").map((work) => work.id),
        activatedAt: now(),
        sourceEventCursor:
          this.store.db
            .prepare("SELECT MAX(rowid) AS cursor FROM coordinator_events WHERE session_id=?")
            .get(record.from.sessionId ?? null)?.cursor ?? null,
        acceptedUserCursor:
          this.store.db
            .prepare(
              "SELECT rowid AS position,id FROM messages WHERE role='user' ORDER BY rowid DESC LIMIT 1",
            )
            .get() ?? null,
      };
      this.store.set("chat-handoff", activated);
      const sources = [
        ...(previous?.from ?? []),
        ...(record.from.coordinatorId
          ? [{ ...record.from, coordinatorId: record.from.coordinatorId }]
          : []),
      ];
      for (const from of sources)
        this.store.set(`runtime-handoff:${from.coordinatorId}:${record.to.coordinatorId}`, {
          ...activated,
          from,
          acknowledgedAt: sourceAck.acknowledgedAt ?? sourceAck.at,
        });
      for (const work of this.store.all("work"))
        if (
          !work.run_id &&
          this.native.owns(work) &&
          !this.store.get(`stop:${work.id}`) &&
          ["queued", "saved"].includes(work.status)
        ) {
          this.store.set(`work-source-history:${work.id}`, {
            source: this.store.get(`work-source:${work.id}`),
            coordinatorId: work.coordinator_id,
            threadId: work.thread_id,
            runId: work.run_id,
            messageId: work.message_id,
            epoch,
          });
          this.store.set(`work-source:${work.id}`, {
            backend: "tot-t3",
            sessionId: target.id,
            epoch,
            environmentId: target.environmentId,
            threadId: target.threadId,
          });
          this.chat.update(work.id, {
            coordinator_id: record.to.coordinatorId,
            thread_id: target.threadId,
            status: "queued",
          });
        }
      if (record.from.sessionId) {
        const source = this.native.session(record.from.sessionId);
        if (!source) throw new Error("The original native source is no longer available.");
        this.native.saveSession({ ...source, state: "retired" });
      }
      for (const row of this.store.db
        .prepare("SELECT key,value FROM settings WHERE key LIKE 'photo:%'")
        .all()) {
        if (typeof row.key !== "string" || !row.key.startsWith("photo:")) continue;
        const photo = this.store.get(row.key as `photo:${string}`);
        if (photo && !photo.claimed && photo.providerSessionId === record.from.sessionId)
          this.store.set(row.key, {
            ...photo,
            originalProviderSessionId: photo.providerSessionId,
            providerSessionId: target.id,
          });
      }
      this.store.set("coordinator-backend", "tot-t3");
    });
    this.native.close();
    if (resume) this.chat.recover();
    this.notify();
    return this.store.get("chat-handoff");
  }
  cancel({ epoch }: { epoch: string }) {
    const record = this.store.get("chat-handoff");
    if (
      !record ||
      record.epoch !== epoch ||
      !["prepared", "acknowledged", "activation-blocked"].includes(record.phase)
    )
      throw new Error(
        "Choose the exact unactivated Tot Chat handoff. Uncertain thread creation requires explicit reconciliation.",
      );
    this.store.set("chat-handoff", { ...record, phase: "cancelled", cancelledAt: now() });
    this.native.recover();
    this.notify(["connection"]);
    return this.view();
  }
  async pause({ epoch }: { epoch: string }) {
    const record = this.store.get("chat-handoff"),
      session = this.chat.session();
    if (record?.epoch === epoch && record.phase === "paused" && record.queueHolds)
      return this.holdPausedQueues(record);
    if (
      !record ||
      record.epoch !== epoch ||
      (record.phase !== "active" && !(record.phase === "paused" && !record.queueHolds)) ||
      session?.id !== record.to.sessionId ||
      session.epoch !== epoch ||
      session.threadId !== record.to.threadId ||
      session.environmentId !== record.to.environmentId ||
      session.environmentId !== this.chat.rpc.runtime().environmentId ||
      session.state !== "idle" ||
      session.activeInputId ||
      session.activeRunId ||
      this.chat.pending().length
    )
      throw new Error(
        "Pausing Tot Chat requires the exact active epoch and an idle decision-free conversation.",
      );
    this.assertNoUncertainty();
    const backgroundParent = this.store.get("chat-background-parent");
    const background =
      backgroundParent?.sessionId === session.id && backgroundParent.epoch === epoch
        ? this.chat.session(this.store.get("chat-background-session"))
        : null;
    if (
      background &&
      (background.state !== "idle" ||
        background.activeInputId ||
        background.activeRunId ||
        background.environmentId !== session.environmentId ||
        this.chat.backgroundCoordinator?.pending().length)
    )
      throw new Error("Finish the private coordination turn before pausing Tot Chat.");
    const sessions = [session, ...(background ? [background] : [])];
    if (
      this.store.all("work").some(
        (work) =>
          sessions.some((owner) => {
            const source = this.store.get(`work-source:${work.id}`);
            return (
              source?.backend === "tot-t3" &&
              source.sessionId === owner.id &&
              source.epoch === owner.epoch
            );
          }) &&
          !["completed", "failed", "blocked", "interrupted", "cancelled"].includes(work.status),
      )
    )
      throw new Error("Finish the accepted Tot Chat work and children before pausing its intake.");
    const pauseId = randomUUID();
    const paused: ChatHandoffRecord = {
      ...record,
      phase: "paused",
      pausedAt: now(),
      pauseId,
      queueResumes: undefined,
      queueHolds: sessions.map((owner) => ({
        sessionId: owner.id,
        epoch: owner.epoch,
        environmentId: owner.environmentId,
        threadId: owner.threadId,
        commandId: `tot-pause:${hash([pauseId, owner.id, owner.epoch, owner.environmentId, owner.threadId])}`,
        state: "pending",
      })),
      rollback:
        "Intake paused. Original conversation and native/T3 references retained. No old backend is automatically revived.",
    };
    // Revoke every coordinator tool and report grant before the first asynchronous native call.
    this.store.transaction(() => {
      this.store.set("coordinator-backend", "paused");
      this.store.set("chat-handoff", paused);
    });
    this.notify(["connection"]);
    return this.holdPausedQueues(paused);
  }
  private async holdPausedQueues(record: ChatHandoffRecord) {
    const current = () => this.lifecycleRecord(record, "paused", "paused");
    try {
      for (const target of record.queueHolds ?? []) {
        const saved = current();
        const owner = this.chat.session(target.sessionId);
        const retained = saved.queueHolds?.find((row) => row.commandId === target.commandId);
        const identity = (row: typeof target) => [
          row.sessionId,
          row.epoch,
          row.environmentId,
          row.threadId,
          row.commandId,
        ];
        if (
          target.environmentId !== record.to.environmentId ||
          owner?.epoch !== target.epoch ||
          owner.threadId !== target.threadId ||
          owner.environmentId !== target.environmentId ||
          !retained ||
          hash(identity(retained)) !== hash(identity(target))
        ) {
          throw new Error("The former coordinator queue owner changed; its queue was not touched.");
        }
        if (retained.state === "held") continue;
        await this.chat.command({
          type: "queue.hold",
          threadId: target.threadId,
          commandId: target.commandId,
        });
        const latest = current();
        this.store.set("chat-handoff", {
          ...latest,
          error: undefined,
          queueHolds: latest.queueHolds?.map((row) =>
            row.commandId === target.commandId ? { ...row, state: "held" } : row,
          ),
        });
      }
    } catch (error) {
      const saved = this.store.get("chat-handoff");
      if (
        saved?.epoch === record.epoch &&
        saved.pauseId === record.pauseId &&
        saved.phase === "paused"
      )
        this.store.set("chat-handoff", {
          ...saved,
          error: `Tot is paused. Queue hold needs retry: ${errorMessage(error)}`,
        });
      this.notify(["connection"]);
      throw error;
    }
    this.notify(["connection"]);
    return this.view();
  }
  private lifecycleRecord(record: ChatHandoffRecord, phase: string, backend: "paused" | "tot-t3") {
    const saved = this.store.get("chat-handoff"),
      session = this.chat.session();
    if (
      saved?.epoch !== record.epoch ||
      saved.pauseId !== record.pauseId ||
      saved.phase !== phase ||
      hash(saved.to) !== hash(record.to) ||
      this.store.get("coordinator-backend") !== backend ||
      session?.id !== record.to.sessionId ||
      session.epoch !== record.epoch ||
      session.environmentId !== record.to.environmentId ||
      session.threadId !== record.to.threadId ||
      this.chat.rpc.runtime().environmentId !== record.to.environmentId
    )
      throw new Error("The coordinator identity changed; its lifecycle receipt was not applied.");
    return saved;
  }
  async resume({ epoch, pauseId }: { epoch: string; pauseId?: string }) {
    let record = this.store.get("chat-handoff");
    if (record?.epoch === epoch && record.phase === "paused" && !record.pauseId && !pauseId) {
      // Older paused installations have no cycle ID. The explicit resume first establishes
      // the same verified holds; it never temporarily restores coordinator authority.
      if (!record.queueHolds) {
        await this.pause({ epoch });
        record = this.store.get("chat-handoff");
      } else {
        this.lifecycleRecord(record, "paused", "paused");
        record = { ...record, pauseId: randomUUID() };
        this.store.set("chat-handoff", record);
      }
      pauseId = record?.pauseId;
    }
    if (
      !record ||
      record.epoch !== epoch ||
      !pauseId ||
      record.pauseId !== pauseId ||
      !record.queueHolds?.length
    )
      throw new Error("Choose the exact paused Tot conversation and pause cycle before resuming.");
    if (
      record.phase === "active" &&
      record.queueResumes?.length === record.queueHolds.length &&
      record.queueResumes.every((row) => row.state === "resumed")
    ) {
      this.lifecycleRecord(record, "active", "tot-t3");
      return this.view();
    }
    if (record.phase === "resuming") {
      this.lifecycleRecord(record, "resuming", "tot-t3");
      // Only an explicit retry can replace a command the native backend confirmed it rejected.
      if (record.queueResumes?.some((row) => row.state === "rejected")) {
        record = {
          ...record,
          error: undefined,
          queueResumes: record.queueResumes.map((row) =>
            row.state === "rejected"
              ? { ...row, commandId: `tot-resume:${randomUUID()}`, state: "pending" }
              : row,
          ),
        };
        this.store.set("chat-handoff", record);
      }
      return this.resumeQueues(record);
    }
    this.lifecycleRecord(record, "paused", "paused");
    await this.holdPausedQueues(record);
    record = this.lifecycleRecord(record, "paused", "paused");
    if (record.queueHolds!.some((row) => row.state !== "held"))
      throw new Error("Confirm the former coordinator queue holds before resuming.");
    const resuming: ChatHandoffRecord = {
      ...record,
      phase: "resuming",
      error: undefined,
      queueResumes: record.queueHolds!.map((row) => ({
        holdCommandId: row.commandId,
        commandId: `tot-resume:${hash([pauseId, row.commandId])}`,
        state: "pending",
      })),
    };
    // The user's explicit resume restores this same owner before its queued turns can run.
    this.store.transaction(() => {
      this.store.set("chat-handoff", resuming);
      this.store.set("coordinator-backend", "tot-t3");
    });
    this.notify(["connection"]);
    return this.resumeQueues(resuming);
  }
  private async resumeQueues(record: ChatHandoffRecord) {
    try {
      for (const target of record.queueResumes ?? []) {
        const saved = this.lifecycleRecord(record, "resuming", "tot-t3");
        const retained = saved.queueResumes?.find((row) => row.commandId === target.commandId);
        const held = saved.queueHolds?.find((row) => row.commandId === target.holdCommandId);
        const owner = held && this.chat.session(held.sessionId);
        if (
          !retained ||
          retained.holdCommandId !== target.holdCommandId ||
          held?.state !== "held" ||
          held.environmentId !== record.to.environmentId ||
          owner?.epoch !== held.epoch ||
          owner.threadId !== held.threadId ||
          owner.environmentId !== held.environmentId
        )
          throw new Error(
            "The held coordinator queue owner changed; no replacement queue was resumed.",
          );
        if (retained.state === "resumed") continue;
        if (retained.state === "rejected")
          throw new Error("Repair the native queue error, then retry Resume Tot.");
        try {
          await this.chat.command({
            type: "queue.resume",
            commandId: target.commandId,
            threadId: held.threadId,
          });
        } catch (error) {
          if (isRecord(error) && error.publicTag === "OrchestratorCommandPreviouslyRejectedError") {
            const latest = this.lifecycleRecord(record, "resuming", "tot-t3");
            this.store.set("chat-handoff", {
              ...latest,
              queueResumes: latest.queueResumes?.map((row) =>
                row.commandId === target.commandId ? { ...row, state: "rejected" } : row,
              ),
            });
          }
          throw error;
        }
        const latest = this.lifecycleRecord(record, "resuming", "tot-t3");
        this.store.set("chat-handoff", {
          ...latest,
          queueResumes: latest.queueResumes?.map((row) =>
            row.commandId === target.commandId ? { ...row, state: "resumed" } : row,
          ),
        });
      }
      const saved = this.lifecycleRecord(record, "resuming", "tot-t3");
      if (
        saved.queueResumes?.length !== saved.queueHolds?.length ||
        !saved.queueResumes?.every((row) => row.state === "resumed")
      )
        throw new Error("The saved queue resume is incomplete.");
      this.store.set("chat-handoff", { ...saved, phase: "active", error: undefined });
    } catch (error) {
      const saved = this.store.get("chat-handoff");
      if (
        saved?.epoch === record.epoch &&
        saved.pauseId === record.pauseId &&
        saved.phase === "resuming"
      )
        this.store.set("chat-handoff", {
          ...saved,
          error: `Resume is awaiting confirmation: ${errorMessage(error)}`,
        });
      this.notify(["connection"]);
      throw error;
    }
    this.chat.recover();
    this.chat.backgroundCoordinator?.recover();
    this.notify(["connection"]);
    return this.view();
  }
  recover() {
    const record = this.store.get("chat-handoff");
    if (
      record?.phase === "resuming" &&
      !record.queueResumes?.some((row) => row.state === "rejected") &&
      !this.activating
    ) {
      this.activating = true;
      void this.resumeQueues(record)
        .catch(() => {})
        .finally(() => {
          this.activating = false;
        });
      return;
    }
    if (
      record?.phase === "paused" &&
      record.queueHolds?.some((row) => row.state === "pending") &&
      !this.activating
    ) {
      this.activating = true;
      void this.holdPausedQueues(record)
        .catch(() => {})
        .finally(() => {
          this.activating = false;
        });
      return;
    }
    if (
      record?.phase !== "acknowledged" ||
      this.activating ||
      this.native.session()?.state !== "idle" ||
      this.native.session()?.activeInputId
    )
      return;
    this.activating = true;
    void this.activate({ epoch: record.epoch })
      .catch((error) => {
        if (this.store.get("chat-handoff")?.phase === "acknowledged")
          this.store.set("chat-handoff", {
            ...record,
            phase: "activation-blocked",
            error: errorMessage(error),
          });
        this.notify(["connection"]);
      })
      .finally(() => {
        this.activating = false;
      });
  }
  view() {
    return { chat: this.chat.view(), migration: this.store.get("chat-handoff") };
  }
}

const terminalStatus = (status: string) =>
  ["completed", "failed", "interrupted", "cancelled"].includes(status);
