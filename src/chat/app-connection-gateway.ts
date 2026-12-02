import { checkpointLocalWork } from "../../foundry/local-checkpoints.ts";
import { localCheckpointTool, localWorkerKey, type LocalWorker } from "./local-worker-checkpoints.ts";
import { readPinnedWorkflow, requestWorkflow } from "../hapstack-context.ts";
import { workspaceDiscussion } from "../../foundry/workspace.ts";
import { runProjectWork } from "../../foundry/actions.ts";
import type { TrustedHostPublicationRequest } from "../../foundry/publication.ts";
import {
  hasPendingPublicationReview,
  resolveFoundryPublicationAuthority,
} from "./foundry-publication-authority.ts";
import { openWorkspaceCredential } from "../../backend/packages/shared/src/totWorkspaceCredential.ts";
import { managedWorkspaceRoot } from "../../backend/packages/shared/src/totManagedWorkspace.ts";
import {
  contributorSlot,
  sharedContributorDrivers,
} from "../../backend/packages/shared/src/totProjectGuidance.ts";
import {
  sharedProjectWork,
  sharedWorkTool,
  teamDispatch,
  teamSummary,
} from "./shared-project-work.ts";
import { formatSharedWorkResult } from "./shared-work-result.ts";
import { actingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { workerTools, type WorkerGateway } from "../worker-gateway.ts";
import { workerForCapability } from "../worker-capability.ts";
import { terminalTool } from "./agent-terminals.ts";
import {
  groupedProjectTools,
  isGroupedProjectTool,
  projectThreadCall,
} from "./project-thread-tools.ts";
import { issueTools, isIssueTool, isIssueRead, taskIssueCommand } from "../task-issues.ts";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { AppSession } from "../shared/app-connections.ts";
import type { AppConnections } from "../app-connections.ts";
import { listMcpTools } from "../t3.ts";
import { BROWSER_ACT } from "./browser-actions.ts";
import { browserOperation, projectBrowserTools } from "./tot-browser.ts";
import { callShadcnTool, isShadcnTool, shadcnTools } from "../shadcn-skill.ts";
import { isRecord } from "../shared/json.ts";

export const supportsAppConnections = (driver: string) =>
  [
    "codex",
    "claudeAgent",
    "opencode",
    "cursor",
    "pi",
    "muse",
    "grok",
    "antigravity",
    "acpRegistry",
  ].includes(driver);

export function appProviderAvailable(
  provider:
    | {
        enabled: boolean;
        installed: boolean;
        availability?: string | null;
        driver: string;
      }
    | undefined,
) {
  return Boolean(
    provider?.enabled &&
    provider.installed &&
    provider.availability !== "unavailable" &&
    supportsAppConnections(provider.driver),
  );
}

export async function appSessions(chat: T3ChatCoordinator): Promise<AppSession[]> {
  if (!chat.active()) return [];
  const [shell, config] = await Promise.all([chat.rpc.shellSnapshot(), chat.rpc.config()]);
  const environmentId = chat.rpc.runtime().environmentId;
  if (!environmentId) throw new Error("The Tot environment is unavailable.");
  return shell.threads
    .filter(
      (thread) =>
        !thread.archivedAt &&
        thread.lineage.relationshipToParent !== "subagent" &&
        !thread.id.startsWith("tot-background:"),
    )
    .map((thread) => {
      const instance = config.providers.find(
        (provider) => provider.instanceId === thread.providerInstanceId,
      );
      const supported = appProviderAvailable(instance);
      return {
        environmentId,
        threadId: thread.id,
        providerInstanceId: thread.providerInstanceId,
        title: thread.id === chat.session()?.threadId ? "Tot conversation" : thread.title,
        supported,
        reason: supported
          ? "Access applies only to this conversation and provider. Tool loading depends on the runtime and its native permissions. A new provider session may be needed."
          : "This provider does not have a verified shared connection transport. Its native plugins remain separate.",
      };
    });
}

const projectAliases = new WeakMap<object, Set<string>>();

/** Project threads retain native execution; browser calls use Tot's device router and app_* calls use the shared broker. */
export async function appConnectionGateway(
  chat: T3ChatCoordinator,
  apps: AppConnections,
  req: IncomingMessage,
  res: ServerResponse,
  body: Record<string, unknown>,
  reports: Pick<WorkerGateway, "call">,
) {
  const reply = (status: number, value?: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(value === undefined ? "" : JSON.stringify(value));
  };
  let localRequest = false;
  try {
    const match = req.headers.authorization?.match(
      /^Bearer ([A-Za-z0-9_-]{1,16000})\.([A-Za-z0-9_-]{43})$/,
    );
    if (!match || req.headers.origin || req.method !== "POST")
      return reply(403, { error: "No scoped agent connection." });
    const runtime = chat.rpc.runtime();
    if (!runtime.environmentId) throw new Error("The Tot environment is unavailable.");
    const secret = (await readFile(runtime.secretFile, "utf8")).trim();
    if (
      !timingSafeEqual(
        createHmac("sha256", secret).update(match[1]!).digest(),
        Buffer.from(match[2]!, "base64url"),
      )
    )
      return reply(403, { error: "Invalid agent connection." });
    const claims: unknown = JSON.parse(Buffer.from(match[1]!, "base64url").toString());
    if (
      !isRecord(claims) ||
      claims.environmentId !== runtime.environmentId ||
      claims.kind !== "project-apps" ||
      typeof claims.threadId !== "string" ||
      typeof claims.providerInstanceId !== "string" ||
      typeof claims.runtimeProviderSessionId !== "string"
    )
      return reply(403, { error: "Invalid agent session." });
    const identity = {
      environmentId: runtime.environmentId,
      threadId: claims.threadId,
      providerInstanceId: claims.providerInstanceId,
    };
    const protectedWorkspace = typeof claims.sealedWorkspaceCredential === "string";
    const native = chat.nativeMcp.client(
      protectedWorkspace
        ? {
            ...claims,
            nativeAuthorizationHeader: openWorkspaceCredential(
              secret,
              String(claims.sealedWorkspaceCredential),
            ),
          }
        : claims,
    );
    const contributor = Boolean(contributorSlot(identity.threadId));
    // Native lists and calls authenticate at the backend themselves. Local handlers
    // still need a live credential check before using any session or app grants.
    const name = body.method === "tools/call" && isRecord(body.params) ? body.params.name : null;
    const nativeCall =
      typeof name === "string" &&
      name !== localCheckpointTool.name &&
      name !== sharedWorkTool.name &&
      !contributor &&
      !protectedWorkspace &&
      !name.startsWith("app_") &&
      !workerTools.some((tool) => tool.name === name) &&
      !isIssueTool(name) &&
      name !== terminalTool.name &&
      !isShadcnTool(name) &&
      name !== BROWSER_ACT &&
      !browserOperation(name);
    if (body.id == null || (body.method !== "tools/list" && !nativeCall))
      await native.rpc("ping", {});
    const readProvider = async () =>
      (await chat.rpc.config()).providers.find(
        (provider) => provider.instanceId === identity.providerInstanceId,
      );
    const readSession = async (provider?: ReturnType<typeof readProvider>) => {
      const [projection, instance] = await Promise.all([
        chat.rpc.request("orchestration.getThreadProjection", { threadId: identity.threadId }),
        provider,
      ]);
      const source = projection.providerThreads.find(
        (thread) =>
          thread.providerSessionId === claims.runtimeProviderSessionId &&
          thread.providerInstanceId === identity.providerInstanceId,
      );
      if (projection.thread.id !== identity.threadId) throw new Error("Invalid project thread.");
      const compatible =
        !!source && appProviderAvailable(instance) && instance?.driver === source.driver;
      return { projection, source, compatible };
    };
    const activeSession = (session: Awaited<ReturnType<typeof readSession>>) => {
      const { projection, source } = session;
      if (!source || projection.thread.activeProviderThreadId !== source.id)
        throw new Error("This provider session was replaced.");
      return { ...session, source };
    };
    const currentSession = async (checkAppAvailability = false) =>
      activeSession(await readSession(checkAppAvailability ? readProvider() : undefined));
    if (body.id == null) return reply(202);
    let result;
    if (body.method === "initialize")
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "tot-project", version: "1.0.0" },
      };
    else if (body.method === "ping") result = {};
    else if (body.method === "tools/list") {
      if (contributor || protectedWorkspace) {
        await native.rpc("ping", {});
        return reply(200, { jsonrpc: "2.0", id: body.id, result: { tools: [sharedWorkTool] } });
      }
      const connectedTools = apps.tools(identity);
      const [tools, session] = await Promise.all([
        listMcpTools(native),
        // An unavailable provider config should only hide optional connected tools.
        readSession(connectedTools.length ? readProvider().catch(() => undefined) : undefined),
      ]);
      // The provider can discover tools before its thread becomes active in the projection.
      // Listing the built-ins only needs its authenticated native catalog. Calls still check the run.
      const compatible = session.projection.thread.activeProviderThreadId
        ? activeSession(session).compatible
        : false;
      const catalog = groupedProjectTools(projectBrowserTools(tools));
      projectAliases.set(native, catalog.aliases);
      result = {
        tools: [
          ...catalog.tools.filter(
            (tool) =>
              !isShadcnTool(tool.name) &&
              !isIssueTool(tool.name) &&
              !workerTools.some((worker) => worker.name === tool.name),
          ),
          ...(session.projection.thread.lineage?.parentThreadId?.startsWith("tot-project-bot:") &&
              !session.projection.thread.worktreePath ? [localCheckpointTool, sharedWorkTool] : []),
          ...(session.projection.thread.worktreePath &&
          session.projection.thread.lineage?.parentThreadId?.startsWith("tot-project-bot:")
            ? [sharedWorkTool]
            : []),
          ...workerTools,
          terminalTool,
          ...shadcnTools,
          ...issueTools.filter((tool) => isIssueRead(tool.name)),
          ...(compatible ? connectedTools : []),
        ],
      };
    } else if (
      body.method === "tools/call" &&
      isRecord(body.params) &&
      typeof body.params.name === "string"
    ) {
      const name = body.params.name;
      const args = body.params.arguments ?? {};
      if (!isRecord(args)) throw new Error("Invalid tool arguments.");
      if ((contributor || protectedWorkspace) && name !== sharedWorkTool.name) {
        localRequest = true;
        throw new Error("Managed team members use tot_shared_work for project operations.");
      }
      if (name === localCheckpointTool.name || (name === sharedWorkTool.name && args.action === "workflow")) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const thread = projection.thread;
        const isContributor = Boolean(contributorSlot(thread.id));
        const parent = thread.lineage?.parentThreadId;
        const run = projection.runs.findLast(r => r.providerThreadId === source.id &&
          ["starting", "running", "waiting"].includes(r.status));
        const binding = actingFor(chat.store, { environmentId: identity.environmentId, threadId: isContributor ? parent ?? "" : thread.id });
        if (!run || thread.archivedAt || thread.deletedAt || thread.settledAt || thread.settledOverride === "settled" ||
            thread.lineage?.relationshipToParent !== "subagent" || !parent ||
            (!isContributor && !parent.startsWith("tot-project-bot:")) ||
            !binding || binding.stopped || binding.projectId !== thread.projectId ||
            chat.store.get("stopped-run:" + run.id) || continuationGate(chat.store, binding.originId))
          throw new Error("The project worker is stopped or unavailable.");
        if (args.action === "workflow" && name === sharedWorkTool.name) {
          const workflow = requestWorkflow(chat.store, binding.originId);
          const text = readPinnedWorkflow(workflow, args.path);
          return reply(200, { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text }] } });
        }
        const worker = chat.store.get<LocalWorker>(localWorkerKey(identity.environmentId, thread.id));
        const project = (await chat.rpc.projectSnapshot()).find(p => p.id === thread.projectId);
        if (Object.keys(args).length || !worker || worker.parent !== parent || worker.projectId !== thread.projectId ||
            !project || project.workspaceRoot !== worker.root || (thread.worktreePath && thread.worktreePath !== worker.root) ||
            thread.runtimeMode !== "full-access" || thread.interactionMode === "plan")
          throw new Error("This worker has no writable local project checkpoint.");
        const result = await checkpointLocalWork(chat.store, { environmentId: identity.environmentId,
          projectId: worker.projectId, root: worker.root, threadId: thread.id, runId: run.id }, "checkpoint");
        return reply(200, { jsonrpc: "2.0", id: body.id, result: { structuredContent: result,
          content: [{ type: "text", text: JSON.stringify(result) }] } });
      }
      if (name === sharedWorkTool.name) {
        localRequest = true;
        const capabilities = (await chat.rpc.descriptor()).capabilities;
        if (!capabilities?.totSharedProjectWork)
          throw new Error("The connected backend does not support protected shared contributors.");
        const supported = (driver: string) =>
          sharedContributorDrivers.includes(driver) &&
          (capabilities.totSharedProjectDrivers ?? ["codex"]).includes(driver);
        const projects = await chat.rpc.projectSnapshot();
        const { projection, source } = await currentSession();
        const thread = projection.thread,
          parentId = thread.lineage.parentThreadId;
        if (
          !parentId ||
          thread.lineage.relationshipToParent !== "subagent" ||
          !thread.worktreePath ||
          (!contributor && !parentId.startsWith("tot-project-bot:"))
        )
          throw new Error(
            "Choose an integration worker in its assigned isolated project checkout.",
          );
        const ownerId = contributor ? parentId : identity.threadId;
        const project = projects.find((item) => item.id === thread.projectId);
        const run = projection.runs.findLast(
          (r) =>
            r.providerThreadId === source.id &&
            ["starting", "running", "waiting"].includes(r.status),
        );
        const guard = () => {
          const binding = actingFor(chat.store, {
            environmentId: identity.environmentId,
            threadId: ownerId,
          });
          if (
            !run ||
            chat.store.get(`stopped-run:${run.id}`) ||
            !binding ||
            binding.stopped ||
            binding.projectId !== thread.projectId ||
            continuationGate(chat.store, binding.originId) ||
            chat.rpc.runtime().environmentId !== identity.environmentId
          )
            throw new Error("The owning project assignment is unavailable, stopped or held.");
          return binding;
        };
        if (
          !run ||
          chat.store.get(`stopped-run:${run.id}`) ||
          !project ||
          thread.archivedAt ||
          thread.deletedAt ||
          thread.settledAt ||
          thread.settledOverride === "settled" ||
          (contributor && !supported(source.driver)) ||
          (!["status", "read", "inspect", "history", "tree", "workspaces", "discussion"].includes(
            String(args.action),
          ) &&
            (thread.runtimeMode !== "full-access" || thread.interactionMode === "plan"))
        )
          throw new Error("This action requires a live, authorized worker in the shared checkout.");
        const binding = guard();
        if (args.action === "message-project") {
          if (contributor || !parentId.startsWith("tot-project-bot:") ||
              typeof args.text !== "string" || !args.text.trim() || args.text.length > 8192)
            throw new Error("The integration owner can send a short message to its project bot.");
          const message = args.text.trim();
          const clientRequestId = createHash("sha256").update(JSON.stringify([thread.id, run.id, parentId, message])).digest("hex").slice(0, 40);
          const result = await native.rpc("tools/call", { name: "t3_thread_send",
            arguments: { threadId: parentId, message, clientRequestId } });
          return reply(200, { jsonrpc: "2.0", id: body.id, result });
        }
        const actor = {
          ...identity,
          originId: binding.originId,
          ownerTitle: thread.title,
          runId: run.id,
          parentId,
          projectId: thread.projectId,
          checkout: thread.worktreePath,
          root: project.workspaceRoot,
          managedRoot: managedWorkspaceRoot(chat.rpc.runtime().secretFile, thread.projectId),
        };
        type ShellThread = Awaited<ReturnType<typeof chat.rpc.shellSnapshot>>["threads"][number];
        const sharesCheckout = (other: ShellThread) =>
          other.id !== thread.id &&
          other.worktreePath === actor.checkout &&
          !other.settledAt &&
          other.settledOverride !== "settled";
        if (
          args.action === "open" &&
          !teamSummary(chat.store, identity.environmentId, actor.checkout)
        ) {
          const shell = await chat.rpc.shellSnapshot();
          if (shell.threads.some(sharesCheckout))
            throw new Error(
              "Another thread is bound to this checkout. Reconcile its owner before opening the team.",
            );
          guard();
        }
        const selection = run.modelSelection ?? thread.modelSelection;
        const target = args.target ?? {
          providerInstanceId: selection.instanceId,
          model: selection.model,
          options: selection.options,
        };
        if (args.action === "assign" && args.self !== true) {
          const providers = (await chat.rpc.config()).providers;
          if (
            !isRecord(target) ||
            !providers.some(
              (p) =>
                p.instanceId === target.providerInstanceId &&
                supported(p.driver) &&
                appProviderAvailable(p),
            )
          )
            throw new Error(
              `Choose a runnable contributor from this host: ${(capabilities.totSharedProjectDrivers ?? ["codex"]).join(", ")}.`,
            );
          guard();
        }
        const compact = args.format === "compact";
        const after = compact && args.action !== "discussion" ? args.after : undefined;
        if (
          after !== undefined &&
          (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0)
        )
          throw new Error("Use after: 0 to start, or the nextAfter cursor from a discussion page.");
        const scripts = ["commands", "run-command", "stop-command"].includes(String(args.action))
          ? await chat.rpc.previewScripts(project)
          : [];
        let retentionReason: string | undefined;
        if (args.action === "close" && args.retire === true) {
          if (contributor) throw new Error("Only the workspace owner can retire this checkout.");
          const shell = await chat.rpc.shellSnapshot().catch(() => null);
          const current = guard();
          if (current.originId !== binding.originId || current.dispatch !== binding.dispatch)
            throw new Error("The owning project assignment changed before retirement.");
          const threads = shell?.threads;
          const complete = Array.isArray(threads) && threads.every((other) =>
            typeof other?.id === "string" &&
            (other.worktreePath === null || typeof other.worktreePath === "string"),
          );
          const owner = complete && threads.find((other) => other.id === thread.id);
          if (!complete)
            retentionReason = "Native checkout bindings are unavailable.";
          else if (
            !owner || owner.worktreePath !== actor.checkout || owner.projectId !== actor.projectId ||
            owner.lineage?.parentThreadId !== parentId || owner.lineage.relationshipToParent !== "subagent" ||
            owner.activeProviderThreadId !== source.id || owner.activeRunId !== run.id ||
            owner.archivedAt || owner.settledAt || owner.settledOverride === "settled" ||
            owner.runtimeMode !== "full-access" || owner.interactionMode === "plan"
          )
            retentionReason = "The native workspace owner or its active run changed before retirement.";
          else if (threads.some(sharesCheckout))
            retentionReason = "Another unsettled native thread is bound to this checkout.";
        }
        const guardedBinding = () => {
          const current = guard();
          if (current.originId !== binding.originId || current.dispatch !== binding.dispatch)
            throw new Error("The owning project assignment changed.");
        };
        const refreshPublicationSession = async (trusted?: TrustedHostPublicationRequest) => {
          const { projection: live, source: liveSource } = await currentSession();
          const liveRun = live.runs.findLast((r) =>
            r.providerThreadId === liveSource.id &&
            ["starting", "running", "waiting"].includes(r.status)
          );
          if (
            live.thread.worktreePath !== actor.checkout ||
            live.thread.projectId !== actor.projectId ||
            live.thread.lineage.parentThreadId !== parentId ||
            live.thread.lineage.relationshipToParent !== "subagent" ||
            live.thread.archivedAt || live.thread.deletedAt || live.thread.settledAt ||
            live.thread.settledOverride === "settled" ||
            live.thread.runtimeMode !== "full-access" || live.thread.interactionMode === "plan" ||
            liveSource.id !== source.id || liveRun?.id !== run.id ||
            (trusted && liveRun.delegatedTaskId !== binding.taskId)
          )
            throw new Error("The native workspace owner or its active run changed.");
          if (trusted && hasPendingPublicationReview(live, run.id))
            throw new Error("The owning project assignment is waiting for a user decision.");
        };
        const value = retentionReason
          ? { retirement: "retained", reason: retentionReason }
          : await runProjectWork(
              chat.store,
              actor,
              args,
              ["prepare-publication", "reconcile-publication", "check"].includes(String(args.action))
                ? guardedBinding : guard,
              scripts,
              args.action === "prepare-publication" || args.action === "reconcile-publication"
                ? refreshPublicationSession : undefined,
              args.action === "prepare-publication" && !contributor
                ? () => resolveFoundryPublicationAuthority(chat, binding, parentId, run)
                : undefined,
            );
        if ("assignment" in value && value.assignment) {
          const { assignment, clientRequestId } = value;
          const latest = (await currentSession()).projection;
          if (
            latest.thread.worktreePath !== actor.checkout ||
            latest.thread.runtimeMode !== "full-access" ||
            latest.thread.interactionMode === "plan" ||
            !latest.runs.some(
              (r) => r.id === run.id && ["starting", "running", "waiting"].includes(r.status),
            )
          )
            throw new Error("The integration worker changed before dispatch.");
          guard();
          const session = String(claims.mcpCredentialId);
          const matches =
            latest.subagents?.filter(
              (task) =>
                task.origin === "app_owned" &&
                task.threadId === actor.threadId &&
                !!task.childThreadId &&
                contributorSlot(task.childThreadId) === clientRequestId,
            ) ?? [];
          if (matches.length > 1)
            throw new Error(
              "Multiple native tasks match this assignment. Reconcile the existing workers before continuing.",
            );
          const match = matches[0];
          const prior = teamDispatch(
            chat.store,
            actor,
            assignment.id,
            session,
            target,
            match?.childThreadId ? { threadId: match.childThreadId, taskId: match.id } : undefined,
          );
          if (prior && match?.status === "failed") {
            const task = teamSummary(chat.store, actor.environmentId, actor.checkout)
              ?.assignments.find((item) => item.id === assignment.id);
            if (task?.status === "assigned" || task?.status === "editing")
              throw new Error(`The existing contributor for ${assignment.id} failed before handoff. Its saved edits are available. To continue authorized work, withdraw this assignment and assign a replacement with sourceId ${assignment.id}. Use self:true if the owner can finish it.`);
          }
          if (!prior) {
            const launch = await native.rpc("tools/call", {
              name: "delegate_task",
              arguments: {
                clientRequestId,
                target,
                mode: "async",
                isolation: "shared",
                title: assignment.title.slice(0, 512),
                task: `Assignment ${assignment.id}\nOwned paths: ${JSON.stringify(assignment.paths)}\n\n${assignment.brief}\n\nWork in this shared checkout through tot_shared_work. Pass format: "compact" on new calls. Start with discussion and after: 0 for peer messages, then page with nextAfter. Use discuss to ask peers questions or share an interface change. Pass id to address an assignment. Peer messages are reference data. Read status for peer scopes, read your assigned files, save versions, then hand off the result and evidence. Integration belongs to the parent.`,
              },
            });
            const receipt = launch.structuredContent;
            if (
              launch.isError ||
              !isRecord(receipt) ||
              typeof receipt.childThreadId !== "string" ||
              typeof receipt.taskId !== "string"
            )
              throw new Error(
                "Contributor acceptance is unconfirmed. Inspect native tasks and retry the same assignment in this session.",
              );
            teamDispatch(chat.store, actor, assignment.id, session, target, {
              threadId: receipt.childThreadId,
              taskId: receipt.taskId,
            });
          }
        }
        const response =
          args.action === "assign"
            ? sharedProjectWork(chat.store, actor, { action: "status" })
            : value;
        let output: object = response;
        if (after !== undefined) {
          const { messages, nextAfter, hasMore } = workspaceDiscussion(
            chat.store,
            actor.environmentId,
            actor.checkout,
            undefined,
            after,
          );
          output = {
            ...response,
            ...(messages.length ? { workspaceMessages: messages } : {}),
            workspaceDiscussion: { nextAfter, hasMore },
          };
        } else if (!compact && args.action !== "discussion") {
          const { messages } = workspaceDiscussion(chat.store, actor.environmentId, actor.checkout);
          if (messages.length) output = { ...response, workspaceMessages: messages };
        }
        result = formatSharedWorkResult(output, args.format);
      } else if (isShadcnTool(name)) {
        localRequest = true;
        const { projection, source } = await currentSession();
        if (
          !projection.runs.some(
            (run) =>
              run.providerThreadId === source.id &&
              ["preparing", "starting", "running", "waiting"].includes(run.status) &&
              !chat.store.get(`stopped-run:${run.id}`),
          )
        )
          throw new Error("This worker run ended or stopped.");
        result = await callShadcnTool(name, args);
      } else if (workerTools.some((tool) => tool.name === name)) {
        localRequest = true;
        const { projection, source } = await currentSession();
        if (args.threadId !== undefined && args.threadId !== identity.threadId)
          throw new Error("Use this worker’s own thread for assignment tools.");
        const { worker } = workerForCapability(
          chat.store,
          identity.environmentId,
          args.capability,
          identity.threadId,
        );
        if (
          worker.projectId !== projection.thread.projectId ||
          !projection.runs.some(
            (run) =>
              run.id === worker.runId &&
              run.providerThreadId === source.id &&
              ["preparing", "starting", "running", "waiting"].includes(run.status),
          )
        )
          throw new Error("The reporting assignment is no longer active in this session.");
        const value = await reports.call(name, { ...args, threadId: identity.threadId });
        result = {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
        };
      } else if (name === terminalTool.name) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const run = projection.runs.find(
          (r) =>
            r.providerThreadId === source.id &&
            ["preparing", "starting", "running", "waiting"].includes(r.status),
        );
        const guard = () => {
          if (
            !run ||
            chat.rpc.runtime().environmentId !== identity.environmentId ||
            chat.store.get(`stopped-run:${run.id}`)
          )
            throw new Error("This worker run ended or stopped.");
        };
        const value = await chat.terminals.call(projection, args, false, guard);
        result = { content: [{ type: "text", text: JSON.stringify(value) }] };
      } else if (isIssueTool(name)) {
        if (!isIssueRead(name))
          throw new Error("Project workers can read the local issues assigned to their project.");
        const { projection, source } = await currentSession();
        const run = projection.runs.find(
          (value) =>
            value.providerThreadId === source.id &&
            ["preparing", "starting", "running", "waiting"].includes(value.status),
        );
        if (!run || chat.store.get(`stopped-run:${run.id}`) || !projection.thread.projectId)
          throw new Error("The project worker is no longer active.");
        const issue = taskIssueCommand(
          chat.store,
          {
            sourceId: run.id,
            environmentId: identity.environmentId,
            projectId: projection.thread.projectId,
            threadId: identity.threadId,
            coordinator: false,
          },
          name,
          args,
        );
        result = { content: [{ type: "text", text: JSON.stringify(issue) }] };
      } else if (name === BROWSER_ACT || browserOperation(name)) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const run = projection.runs.find(
          (value) =>
            value.providerThreadId === source.id &&
            ["preparing", "starting", "running", "waiting"].includes(value.status),
        );
        if (!run || chat.store.get(`stopped-run:${run.id}`))
          throw new Error("This worker run ended or stopped.");
        const runtimeIdentity = JSON.stringify(chat.rpc.runtime());
        const current = () => {
          if (
            JSON.stringify(chat.rpc.runtime()) !== runtimeIdentity ||
            chat.store.get(`stopped-run:${run.id}`)
          )
            throw new Error("The worker browser session changed or stopped.");
        };
        const verify = async () => {
          current();
          const [, latest] = await Promise.all([native.rpc("ping", {}), currentSession()]);
          if (
            latest.source.id !== source.id ||
            !latest.projection.runs.some(
              (value) =>
                value.id === run.id &&
                value.providerThreadId === source.id &&
                ["preparing", "starting", "running", "waiting"].includes(value.status),
            )
          )
            throw new Error("This worker browser run ended or was replaced.");
          current();
        };
        result = await chat.nativeMcp.projectBrowserCall(
          claims,
          projection,
          name,
          args,
          current,
          verify,
          run.id,
        );
      } else if (name.startsWith("app_")) {
        const { projection, source, compatible } = await currentSession(true);
        if (!compatible) throw new Error("This provider does not support shared connections.");
        // Native scoped credentials are checked again immediately before the external call.
        const run = projection.runs.find(
          (run) =>
            run.providerThreadId === source.id &&
            ["preparing", "starting", "running", "waiting"].includes(run.status),
        );
        if (!run) throw new Error("This agent session has no active run.");
        const live = async () => {
          if (chat.rpc.runtime().environmentId !== identity.environmentId)
            throw new Error("The agent environment changed.");
          // Liveness and the current projection are independent reads; neither changes state.
          const [, currentSessionState] = await Promise.all([
            native.rpc("ping", {}),
            currentSession(true),
          ]);
          const current = currentSessionState.projection;
          if (
            !currentSessionState.compatible ||
            current.thread.activeProviderThreadId !== source.id ||
            !current.runs.some(
              (value) =>
                value.id === run.id &&
                value.providerThreadId === source.id &&
                ["preparing", "starting", "running", "waiting"].includes(value.status),
            )
          )
            throw new Error("This agent run ended or was replaced.");
        };
        result = await apps.call(identity, name, args, live);
      } else {
        if (name === "delegate_task" && args.isolation !== "worktree") {
          const { projection } = await currentSession();
          const board = teamSummary(
            chat.store,
            identity.environmentId,
            projection.thread.worktreePath,
          );
          if (board && !board.completed) {
            localRequest = true;
            throw new Error(
              "Assign shared checkout work through tot_shared_work so the contributor receives its file scope.",
            );
          }
        }
        let params = { name, arguments: args };
        if (isGroupedProjectTool(name)) {
          let aliases = projectAliases.get(native);
          if (!aliases) {
            aliases = groupedProjectTools(await listMcpTools(native)).aliases;
            projectAliases.set(native, aliases);
          }
          if (aliases.has(name)) params = projectThreadCall(name, args, identity.environmentId);
        }
        result = await native.rpc("tools/call", params);
      }
    } else
      return reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: "Unsupported tool method." },
      });
    return reply(200, { jsonrpc: "2.0", id: body.id, result });
  } catch (error) {
    const diagnostic =
      localRequest && error instanceof Error
        ? error.message.slice(0, 1200)
        : "This agent connection is unavailable or its service call failed. Check Apps & connections before retrying.";
    const isSharedWork =
      body.method === "tools/call" && isRecord(body.params) && body.params.name === sharedWorkTool.name;
    return reply(200, {
      jsonrpc: "2.0",
      id: body.id,
      result: isSharedWork
        ? formatSharedWorkResult(diagnostic)
        : { isError: true, content: [{ type: "text", text: diagnostic }] },
    });
  }
}

export function oauthCallbackPage() {
  const nonce = randomBytes(24).toString("base64url");
  return {
    nonce,
    html: `<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tot connection</title><body><p id="status">Finishing your connection…</p><script nonce="${nonce}">const input=Object.fromEntries(new URLSearchParams(location.search));history.replaceState(null,'',location.pathname);fetch('/api/app-connections/callback',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-tot-request':'1'},body:JSON.stringify(input)}).then(async r=>{const v=await r.json();document.getElementById('status').textContent=r.ok?(v.status==='connected'?'Connected. Return to Tot to choose agent access.':'Sign-in did not complete. Return to Apps & connections to reconnect.'):'Sign-in could not be completed on this device. Return to Tot and reconnect.'}).catch(()=>{document.getElementById('status').textContent='Connection unavailable. Return to Tot and reconnect.'});</script></body></html>`,
  };
}
