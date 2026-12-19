import { officeTool, runOffice, officeWrite, allowOfficeEdit } from "../office-tool.ts";
import { workspace as officeWorkspace } from "../workbench.ts";
import { exposeTotTools, nativeTotToolName } from "./tot-tool-catalog.ts";
import { allowsOpeningPullRequest, createPullRequestTool, projectWorkerDelivery, readPullRequestTool, readTotPullRequest } from "./pull-request-tools.ts";
import { GitHubPullRequests } from "../github-pull-requests.ts";
import { rememberWorkerPullRequests } from "./result-cards.ts";
import { projectIdentity } from "./specialist-routing.ts";
import { safeMemoryText } from "../personal-memory.ts";
import { projectBoard, projectBoardTool } from "./project-board.ts";
import { requestWorkflow } from "../hapstack-context.ts";
import { retiredContributorId } from "../../backend/packages/shared/src/retiredProjectSession.ts";
import { workerTools, type WorkerGateway } from "../worker-gateway.ts";
import { workerForCapability } from "../worker-capability.ts";
import { terminalTool } from "./agent-terminals.ts";
import {
  groupedProjectTools,
  isGroupedProjectTool,
  projectThreadCall,
} from "./project-thread-tools.ts";
import { issueTools, isIssueTool, isIssueRead, taskIssueCommand } from "../task-issues.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { AppSession } from "../shared/app-connections.ts";
import type { AppConnections } from "../app-connections.ts";
import { listMcpTools } from "../t3.ts";
import type { Store } from "../store.ts";
import { BROWSER_ACT } from "./browser-actions.ts";
import { browserOperation, projectBrowserTools } from "./tot-browser.ts";
import { callShadcnTool, isShadcnTool, shadcnTools } from "../shadcn-skill.ts";
import { discoverSkills } from "./skill-discovery.ts";
import { callSharedSkill, sharedSkillTool } from "../shared-skills.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { isRecord } from "../shared/json.ts";
import { consultationToolAllowed, isPersonaConsultationThread, personaCollaborationTool } from "./persona-collaboration.ts";
import { workerQaWaitTool } from "./project-worker-wait.ts";
import { checkDelegateTarget, confirmedDelegate, confirmedThreadSend, delegateRequestId, nativeReceipt, nativeTimeout, replayInterrupted } from "./native-delegation.ts";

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
      "sealedWorkspaceCredential" in claims ||
      typeof claims.threadId !== "string" ||
      retiredContributorId(claims.threadId) ||
      typeof claims.providerInstanceId !== "string" ||
      typeof claims.runtimeProviderSessionId !== "string"
    )
      return reply(403, { error: "Invalid agent session." });
    const identity = {
      environmentId: runtime.environmentId,
      threadId: claims.threadId,
      providerInstanceId: claims.providerInstanceId,
    };
    const native = chat.nativeMcp.client(claims);
    // Native lists and calls authenticate at the backend themselves. Local handlers
    // still need a live credential check before using any session or app grants.
    const suppliedName = body.method === "tools/call" && isRecord(body.params) ? body.params.name : null;
    const name = typeof suppliedName === "string" ? nativeTotToolName(suppliedName) : null;
    const nativeCall =
      typeof name === "string" &&
      !name.startsWith("app_") &&
      !workerTools.some((tool) => tool.name === name) &&
      !isIssueTool(name) &&
      name !== terminalTool.name &&
      name !== sharedSkillTool.name &&
      name !== projectBoardTool.name &&
      name !== officeTool.name &&
      name !== readPullRequestTool.name &&
      name !== createPullRequestTool.name &&
      !isShadcnTool(name) &&
      name !== personaCollaborationTool.name &&
      name !== workerQaWaitTool.name &&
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
    // Native children of project workers stay on this gateway, even for advisory runs.
    const consultationThread = isPersonaConsultationThread(identity.threadId);
    const consultationFor = (projection: Awaited<ReturnType<typeof readSession>>["projection"]) =>
      consultationThread
        ? chat.personaCollaboration?.childReceipt(projection)
        : undefined;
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
      const connectedTools = apps.tools(identity);
      const [tools, session] = await Promise.all([
        listMcpTools(native),
        // An unavailable provider config should only hide optional connected tools.
        readSession(connectedTools.length ? readProvider().catch(() => undefined) : undefined),
      ]);
      const advisory = await consultationFor(session.projection);
      if (advisory) {
        chat.personaCollaboration.assertChild(advisory);
        return reply(200, { jsonrpc: "2.0", id: body.id, result: { tools: exposeTotTools([
          ...tools.filter((tool) => consultationToolAllowed(tool.name)),
          ...((advisory.chain?.length ?? 2) < 3 ? [personaCollaborationTool] : []),
        ]) } });
      }
      // The provider can discover tools before its thread becomes active in the projection.
      // Listing the built-ins only needs its authenticated native catalog. Calls still check the run.
      const compatible = session.projection.thread.activeProviderThreadId
        ? activeSession(session).compatible
        : false;
      const catalog = groupedProjectTools(projectBrowserTools(tools));
      const consultation = session.source?.id === session.projection.thread.activeProviderThreadId &&
        chat.personaCollaboration?.workerOwner(claims, session.projection);
      const projectWorker =
        session.projection.thread.lineage?.relationshipToParent === "subagent" &&
        typeof session.projection.thread.lineage?.parentThreadId === "string" &&
        session.projection.thread.lineage.parentThreadId.startsWith("tot-project-bot:");
      projectAliases.set(native, catalog.aliases);
      result = {
        tools: exposeTotTools([
          ...catalog.tools.filter(
            (tool) =>
              !isShadcnTool(tool.name) &&
              tool.name !== personaCollaborationTool.name &&
              tool.name !== workerQaWaitTool.name &&
              tool.name !== sharedSkillTool.name &&
              !isIssueTool(tool.name) &&
              !workerTools.some((worker) => worker.name === tool.name),
          ),
          ...workerTools,
          ...(session.projection.thread.projectId ? [projectBoardTool, readPullRequestTool, officeTool] : []),
          ...(session.projection.thread.projectId && session.projection.thread.runtimeMode === "full-access" &&
            session.projection.thread.interactionMode !== "plan" &&
            projectWorkerDelivery(session.projection)?.kind !== "integration-input" ? [createPullRequestTool] : []),
          ...(projectWorker ? [workerQaWaitTool] : []),
          terminalTool,
          sharedSkillTool,
          ...shadcnTools,
          ...(consultation ? [personaCollaborationTool] : []),
          ...issueTools.filter((tool) => isIssueRead(tool.name)),
          ...(compatible ? connectedTools : []),
        ]),
      };
    } else if (
      body.method === "tools/call" &&
      isRecord(body.params) &&
      typeof body.params.name === "string"
    ) {
      const name = nativeTotToolName(body.params.name);
      const args = body.params.arguments ?? {};
      if (!isRecord(args)) throw new Error("Invalid tool arguments.");
      if (consultationThread) localRequest = true;
      const delegated = consultationThread ? await readSession() : undefined;
      const advisory = delegated && await consultationFor(delegated.projection);
      if (advisory && delegated) {
        localRequest = true;
        activeSession(delegated);
        chat.personaCollaboration.assertChild(advisory);
        if (name !== personaCollaborationTool.name && !consultationToolAllowed(name))
          throw new Error("A persona consultation cannot delegate, send follow-ups or acquire account authority.");
      }
      if (name === personaCollaborationTool.name) {
        localRequest = true;
        const runtimeIdentity = JSON.stringify(runtime);
        const assertCurrent = () => {
          if (JSON.stringify(chat.rpc.runtime()) !== runtimeIdentity || !chat.active())
            throw new Error("The worker tool session changed or stopped.");
          if (advisory) chat.personaCollaboration.assertChild(advisory);
        };
        const { projection } = delegated ? activeSession(delegated) : await currentSession();
        result = await chat.personaCollaboration.call(claims, args, projection, assertCurrent, advisory ?? undefined,
          async () => {
            const [, latest] = await Promise.all([native.rpc("ping", {}), currentSession()]);
            return latest.projection;
          });
      } else if (name === workerQaWaitTool.name) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const { thread } = projection;
        const parentId = thread.lineage?.parentThreadId;
        if (
          thread.lineage?.relationshipToParent !== "subagent" ||
          typeof parentId !== "string" ||
          !parentId.startsWith("tot-project-bot:") ||
          !thread.projectId
        )
          throw new Error("QA waits are available only to project workers.");
        const run = projection.runs.find(
          (value) =>
            value.providerThreadId === source.id &&
            ["preparing", "starting", "running", "waiting"].includes(value.status),
        );
        if (!run || chat.store.get(`stopped-run:${run.id}`))
          throw new Error("This worker run ended or stopped.");
        const runtimeIdentity = JSON.stringify(chat.rpc.runtime());
        const assertCurrent = () => {
          if (
            JSON.stringify(chat.rpc.runtime()) !== runtimeIdentity ||
            !chat.active() ||
            chat.store.get(`stopped-run:${run.id}`)
          )
            throw new Error("This worker run ended or stopped.");
        };
        const value = await chat.nativeMcp.workerWaits.recordQaWait(
          { id: parentId, projectId: thread.projectId },
          {
            threadId: identity.threadId,
            runId: run.id,
            dependency: {
              host: typeof args.host === "string" ? args.host : "",
              deviceId: typeof args.deviceId === "string" ? args.deviceId : "",
              cacheKey: typeof args.cacheKey === "string" ? args.cacheKey : "",
            },
          },
          assertCurrent,
        );
        result = {
          structuredContent: value,
          content: [{ type: "text", text: JSON.stringify(value) }],
        };
      } else if (name === officeTool.name || name === readPullRequestTool.name || name === createPullRequestTool.name) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const { thread } = projection;
        const run = projection.runs.findLast((row) => row.providerThreadId === source.id &&
          ["preparing", "starting", "running", "waiting"].includes(row.status));
        if (!run || !thread.projectId || thread.deletedAt || thread.archivedAt || thread.settledAt)
          throw new Error("Choose an active registered project worker.");
        const scope = { environmentId: identity.environmentId, projectId: thread.projectId };
        const current = () => {
          if (chat.rpc.runtime().environmentId !== identity.environmentId || !chat.active() ||
              chat.store.get(`stopped-run:${run.id}`))
            throw new Error("This project run ended or stopped.");
        };
        let value: unknown;
        if (name === officeTool.name) {
          const guard=()=>{
            current();
            if(officeWrite(args.action))allowOfficeEdit(thread.interactionMode==="plan"?"plan":thread.runtimeMode,chat.store.get("chat-access-ceiling"));
          };
          const {root}=await officeWorkspace(chat.store,scope.projectId,{threadId:thread.id,t3:chat.worker});
          value=await runOffice({root,dataDir:chat.dataDir,owner:JSON.stringify([thread.id,run.id]),guard},args);
        } else if (name === readPullRequestTool.name) {
          value = await readTotPullRequest(chat, args, {
            ...scope, linkedUrl: thread.linkedPullRequest?.url ?? thread.branchPullRequest?.url,
          }, current);
        } else {
          const delivery = projectWorkerDelivery(projection);
          if (delivery?.kind === "integration-input")
            throw new Error("This worker contributes a local commit. Return its SHA and checks to the lead for the combined PR.");
          const owner = await chat.nativeMcp.projectRequestOrigin(projection, identity.environmentId, run.id);
          const request = owner && (chat.work(owner.originId)?.request ?? projectBotRequest(chat.store, owner.originId));
          const verify = async () => {
            current();
            const [{ projection: latest, source: provider }] = await Promise.all([currentSession(), native.rpc("ping", {})]);
            const live = await chat.nativeMcp.projectRequestOrigin(latest, identity.environmentId, run.id);
            if (!owner || !live || !request || !allowsOpeningPullRequest(request) || owner.projectId !== scope.projectId ||
                live.originId !== owner.originId || live.taskId !== owner.taskId || live.projectId !== scope.projectId ||
                latest.thread.branch !== thread.branch || chat.store.get(`stopped-run:${run.id}`) ||
                owner.stopped || live.stopped || continuationGate(chat.store, owner.originId) ||
                (owner.taskId && continuationGate(chat.store, owner.taskId)) ||
                latest.thread.projectId !== scope.projectId || latest.thread.runtimeMode !== "full-access" ||
                latest.thread.interactionMode === "plan" || latest.thread.worktreePath !== thread.worktreePath ||
                !latest.runs.some((row) => row.id === run.id && row.providerThreadId === provider.id &&
                  ["preparing", "starting", "running", "waiting"].includes(row.status)) ||
                (chat.store.get("chat-access-ceiling") ?? "full-access") !== "full-access")
              throw new Error("Opening a PR needs an active full-access worker, and this request holds or forbids a PR or push. Keep the work local and report it. Other work can continue.");
            current();
          };
          const { title, body: description, headSha, base, draft } = args;
          if (!safeMemoryText(title) || !title.trim() || title.length > 240 ||
              typeof description !== "string" || description.length > 16000 ||
              (description && !safeMemoryText(description)) ||
              typeof headSha !== "string" || !/^[a-f0-9]{40}$/u.test(headSha) ||
              (base !== undefined && typeof base !== "string") || (draft !== undefined && typeof draft !== "boolean"))
            throw new Error("Supply a PR title, clean body and exact checked SHA.");
          const project = (await chat.rpc.projectSnapshot()).find((row) => row.id === scope.projectId && !row.deletedAt);
          const repository = project && /^github\.com\/([\w.-]+\/[\w.-]+)$/iu.exec(projectIdentity(project).repository ?? "")?.[1];
          if (!repository) throw new Error("The worker must have an exact registered GitHub repository.");
          await verify();
          const receipt = await new GitHubPullRequests(chat.store).openWorkerPullRequest({
            projectId: scope.projectId, repository, worktreePath: thread.worktreePath,
            ...(delivery ? { integrationCommits: delivery.commits, assignedBranch: thread.branch } : {}),
            title, body: description, headSha,
            ...(typeof base === "string" ? { base } : {}), ...(typeof draft === "boolean" ? { draft } : {}),
          }, verify);
          let linked = false;
          if (!receipt.warning) {
            try {
              await verify();
              // Linking the same URL is idempotent. A lost response must never
              // trigger another PR creation or attach a different request's card.
              const link = await replayInterrupted(() => native.rpc("tools/call", {
                name: "link_pull_request", arguments: { url: receipt.url },
              }), verify);
              const target = nativeReceipt(link);
              linked = !link.isError && target?.host === "github.com" && target.number === receipt.number &&
                typeof target.repository === "string" && target.repository.toLowerCase() === repository.toLowerCase() &&
                target.url === receipt.url;
              if (linked && owner)
                rememberWorkerPullRequests(chat.store, { ...scope, threadId: thread.id, workId: owner.originId }, [{
                  host: "github.com", repository, number: receipt.number, url: receipt.url,
                  headBranch: receipt.branch, baseBranch: receipt.base, headCommit: receipt.headSha, state: "open",
                  ...(receipt.created ? { title, isDraft: Boolean(draft) } : {}),
                }]);
            } catch { /* Preserve the actual PR receipt if the thread can't be linked. */ }
          }
          value = { ...receipt, linked, ...(!linked ? {
            next: "The PR link is unconfirmed. Check this thread and use link_pull_request with the existing URL if needed. Do not recreate it.",
          } : {}) };
        }
        result = { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
      } else if (name === projectBoardTool.name) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const thread = projection.thread;
        const run = projection.runs.findLast((row) => row.providerThreadId === source.id &&
          ["preparing", "starting", "running", "waiting"].includes(row.status));
        if (!run || !thread.projectId || thread.deletedAt || thread.archivedAt || thread.settledAt)
          throw new Error("The project board needs an active project worker.");
        const owner = args.action === "set" || args.action === "clear"
          ? await chat.nativeMcp.projectRequestOrigin(projection, identity.environmentId, run.id) : null;
        const assertCurrent = () => {
          if (!chat.active() || chat.store.get(`stopped-run:${run.id}`) ||
              ((args.action === "set" || args.action === "clear") &&
                (!owner || owner.projectId !== thread.projectId || owner.stopped ||
                  continuationGate(chat.store, owner.originId) ||
                  (owner.taskId && continuationGate(chat.store, owner.taskId)))))
            throw new Error("This project assignment ended, stopped or is held.");
        };
        const value = await projectBoard(chat, {
          environmentId: identity.environmentId, projectId: thread.projectId,
          threadId: thread.id, runId: run.id,
        }, args, assertCurrent);
        result = { structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] };
      } else if (name === sharedSkillTool.name) {
        localRequest = true;
        const { projection, source } = await currentSession();
        const { thread } = projection;
        const run = projection.runs.find((run) => run.providerThreadId === source.id &&
          ["preparing", "starting", "running", "waiting"].includes(run.status));
        if (!run || thread.deletedAt || thread.archivedAt || thread.settledAt || thread.settledOverride === "settled")
          throw new Error("Shared skills need an active project worker run.");
        const owner = await chat.nativeMcp.projectRequestOrigin(projection, identity.environmentId, run.id);
        if (!owner || !thread.projectId || owner.projectId !== thread.projectId)
          throw new Error("Shared skills need the worker's exact accepted request in this project.");
        const skills = await discoverSkills(chat.rpc, identity.providerInstanceId, thread, args);
        if (chat.rpc.runtime().environmentId !== identity.environmentId || owner.stopped ||
            chat.store.get(`stopped-run:${run.id}`) || chat.store.get(`stop:${owner.originId}`) ||
            continuationGate(chat.store, owner.originId) || (owner.taskId && continuationGate(chat.store, owner.taskId)))
          throw new Error("The worker's accepted request changed, stopped or was held.");
        result = callSharedSkill(chat.store, owner.originId, args, skills);
        if ((args.action === "read" || args.action === "invoke") &&
            result.structuredContent && "id" in result.structuredContent &&
            typeof result.structuredContent.id === "string" && result.structuredContent.id.startsWith("hapstack:") &&
            (args.file === undefined || args.file === "SKILL.md")) {
          const pin = requestWorkflow(chat.store, owner.originId);
          if (pin.enabled) chat.store.set(`project-worker-workflow-supplied:${identity.environmentId}:${thread.id}`, {
            environmentId: identity.environmentId, threadId: thread.id,
            version: pin.bundle.version, suppliedAt: new Date().toISOString(),
          });
        }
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
        let params = { name, arguments: args };
        if (isGroupedProjectTool(name)) {
          let aliases = projectAliases.get(native);
          if (!aliases) {
            aliases = groupedProjectTools(await listMcpTools(native)).aliases;
            projectAliases.set(native, aliases);
          }
          if (aliases.has(name)) params = projectThreadCall(name, args, identity.environmentId);
        }
        // Observe only links made on the caller's own accepted run. Other threads can be
        // linked explicitly, but that doesn't make them this request's work.
        const ownLink = (name === "link_pull_request" || name === "link_pull_requests") &&
          (args.threadId === undefined || args.threadId === identity.threadId);
        const session = ownLink ? await currentSession().catch(() => null) : null;
        const run = session?.projection.runs.findLast(row => row.providerThreadId === session.source.id &&
          ["preparing", "starting", "running", "waiting"].includes(row.status));
        if (params.name === "delegate_task" || params.name === "t3_thread_send") {
          localRequest = true;
          if (params.name === "delegate_task") checkDelegateTarget(params.arguments);
          const verify = async (expectedRunId?: string) => {
            const { projection, source } = await currentSession();
            const run = projection.runs.findLast(item => item.providerThreadId === source.id &&
              ["preparing", "starting", "running", "waiting"].includes(item.status));
            if (!run || (expectedRunId && run.id !== expectedRunId) ||
                projection.thread.deletedAt || projection.thread.archivedAt || projection.thread.settledAt)
              throw new Error("This worker run ended or was replaced.");
            const owner = await chat.nativeMcp.projectRequestOrigin(projection, identity.environmentId, run.id);
            if (!chat.active() || chat.rpc.runtime().environmentId !== identity.environmentId ||
                chat.store.get(`stopped-run:${run.id}`) ||
                (!owner && projection.thread.lineage?.rootThreadId?.startsWith("tot-project-bot:")) ||
                (owner && (owner.stopped || owner.projectId !== projection.thread.projectId ||
                  chat.store.get(`stop:${owner.originId}`) || continuationGate(chat.store, owner.originId) ||
                  (owner.taskId && continuationGate(chat.store, owner.taskId)))))
              throw new Error("This worker's assignment ended, stopped or is held.");
            return run.id;
          };
          const runId = await verify();
          const forwarded = { ...params.arguments,
            clientRequestId: params.arguments.clientRequestId ?? delegateRequestId(runId, params.arguments) };
          const send = () => native.rpc("tools/call", { name: params.name, arguments: forwarded },
            nativeTimeout(forwarded, params.name));
          const recheck = async () => { await verify(runId); };
          result = params.name === "delegate_task"
            ? await confirmedDelegate(send, recheck)
            : await confirmedThreadSend(send, recheck, params.arguments.threadId, true);
        } else {
          result = await native.rpc("tools/call", params);
        }
        if (session && run && !result.isError) {
          try {
            const { thread } = session.projection;
            const owner = await chat.nativeMcp.projectRequestOrigin(session.projection, identity.environmentId, run.id);
            if (owner && !owner.stopped && thread.projectId && owner.projectId === thread.projectId) {
              const receipt = nativeReceipt(result);
              const scope = { environmentId: identity.environmentId, threadId: thread.id,
                workId: owner.originId, projectId: thread.projectId };
              if (name === "link_pull_request") rememberWorkerPullRequests(chat.store, scope, [receipt]);
              else if (isRecord(receipt) && Array.isArray(receipt.linked) && Array.isArray(receipt.alreadyLinked)) {
                // The batch receipt groups numbers by repository. Read canonical URLs from
                // the native thread, excluding invalid targets and unrelated existing links.
                const groups = [...receipt.linked, ...receipt.alreadyLinked].filter(isRecord);
                const latest = await currentSession();
                const links = latest.projection.thread.pullRequests?.filter(pr =>
                  pr.source !== "stack-dismissed" && groups.some(group => group.host === pr.host &&
                    group.repository === pr.repository && Array.isArray(group.numbers) && group.numbers.includes(pr.number)));
                rememberWorkerPullRequests(chat.store, scope, (links ?? []).map(pr => ({
                  host: pr.host, repository: pr.repository, number: pr.number, url: pr.url,
                })));
              }
            }
          } catch { /* A card lookup cannot undo a successful native link. */ }
        }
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
    return reply(200, {
      jsonrpc: "2.0",
      id: body.id,
      result: { isError: true, content: [{ type: "text", text: diagnostic }] },
    });
  }
}

export function oauthCallbackPage() {
  const nonce = randomBytes(24).toString("base64url");
  return {
    nonce,
    html: `<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tot connection</title><body><p id="status">Finishing your connection…</p><script nonce="${nonce}">const input=Object.fromEntries(new URLSearchParams(location.search));history.replaceState(null,'',location.pathname);fetch('/api/app-connections/callback',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-tot-request':'1'},body:JSON.stringify(input)}).then(async r=>{const v=await r.json();document.getElementById('status').textContent=r.ok?(v.status==='connected'?'Connected. In the Tot app, open Settings → Apps & connections → MCP servers and choose Refresh apps to review agent access.':'Sign-in did not complete. Return to Apps & connections to reconnect.'):'Sign-in could not be completed on this device. Return to Tot and reconnect.'}).catch(()=>{document.getElementById('status').textContent='Connection unavailable. Return to Tot and reconnect.'});</script></body></html>`,
  };
}

/**
 * The user's words for work a project bot started from its own conversation. That message never
 * becomes a Main request, so its intake receipt is the authority: [session, epoch, environment,
 * device, recipient, text, ...].
 */
export function projectBotRequest(store: Pick<Store, "get">, originId: string) {
  const raw = store.get<string>(`project-bot-input:${originId}`);
  if (!raw) return undefined;
  try {
    const text = (JSON.parse(raw) as unknown[])[5];
    return typeof text === "string" && text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}
