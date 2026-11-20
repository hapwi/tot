import { issueTools } from "../task-issues.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { WorkRow } from "../shared/records.ts";
import { briefingGuidance } from "../shared/briefing.ts";
import { CoordinatorBase } from "./coordinator-base.ts";
import { taskContractSchema } from "../task-contract.ts";
import type { CoordinatorBinding } from "./coordinator-base.ts";
import type { CodexMethods } from "./protocol.ts";
import { codexNotification, codexServerRequest } from "./protocol.ts";
import { isRecord } from "../shared/json.ts";
import type { ProviderRequestRecord } from "../shared/settings.ts";
import type { T3 } from "../t3.ts";
import type { CoordinatorCatalog } from "./catalog.ts";
import type { JsonValue } from "../shared/json.ts";
import type {
  NativeProviderSession,
  ProviderConfiguration,
  ProviderSelection,
  InputReceipt,
} from "../shared/settings.ts";
import type { Model } from "./generated/v2/Model.ts";
import type { ModelListResponse } from "./generated/v2/ModelListResponse.ts";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams.ts";

import { version } from "../version.ts";
import { routineTools } from "../routines.ts";
import { actAsTools } from "../act-as.ts";
import { uiThemeTools } from "../ui-theme.ts";
import { processTools } from "../processes.ts";
import { projectStatusTool } from "../project-status.ts";
import { projectUnregisterTool } from "../chat/project-unregister.ts";

import { rememberStoppedAgent } from "../job-control.ts";
import { stopRun } from "../run-stop.ts";
import { installedCodex } from "./runtime.ts";
import { tokenizeCliArgs } from "./launch-args.ts";
import { coordinatorModels, selectionEvidence, selectionOptions } from "./catalog.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { CodexTransport, isProviderRejection } from "./codex-transport.ts";
import { providerInstructions } from "./instructions.ts";

import { applyMemoryCandidates, factEnvelope } from "../personal-memory.ts";
import { normalizeReplyTarget, replyReference } from "../replies.ts";

import { stopOrderedWork } from "../ordered-work.ts";
import { pendingPhotos, resolvePhotoPath } from "../photos.ts";
import { finishQueuedWork } from "../queue.ts";
import { rememberMedia } from "../artifacts.ts";
import { acknowledgeTaskReports } from "../task-reports.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { recordWorkerEnvironment } from "../connections.ts";
import type { Store } from "../store.ts";

const pin = JSON.parse(readFileSync(new URL("./codex-pin.json", import.meta.url), "utf8"));
const hash = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest("hex");
const now = () => new Date().toISOString();
const modes = ["approval-required", "auto-accept-edits", "full-access"];
const schema = (properties: Record<string, JsonValue>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const string = { type: "string" };
const focusSchema = schema(
  {
    key: string,
    files: { type: "array", items: string },
    integrationOwnerWorkId: string,
    dependsOn: { type: "array", items: string },
  },
  ["key", "files", "integrationOwnerWorkId", "dependsOn"],
);
const tools = [
  ...issueTools,
  ...routineTools,
  ...actAsTools,
  ...uiThemeTools,
  ...processTools,
  projectStatusTool,
  projectUnregisterTool,
  {
    name: "tot_agent_control",
    description:
      "Pause, stop or resume one exact project worker with current user evidence. Pause keeps its composer chip and Play control; stop removes the chip while preserving task history. An actionable continuation authorizes resume; status questions and notifications do not. Preserve holds/approvals. Idempotent; never claims completion or changes provider limits.",
    inputSchema: schema(
      {
        action: { enum: ["pause", "stop", "resume"] },
        threadId: string,
        runId: string,
        environmentId: string,
        evidence: string,
      },
      ["action", "threadId", "runId", "evidence"],
    ),
  },
  {
    name: "tot_tasks",
    description:
      "Read Tot's Tasks bar and canonical task IDs, revisions, outcomes, PRs and recorded commits. Use revision for task activity; use statusRevision as revision for override-status/clear-status. For screenshot references inspect unfiltered visible rows first. includeHistory:true adds unfinished history (stale, blocked, held or partial cards); follow nextOffset. Finished tasks are omitted and counted as finishedCount; find one with an exact query. Unknown delivery stays unknown. Read-only; never resumes or completes work.",
    inputSchema: schema({
      query: string,
      projectId: string,
      offset: { type: "integer", minimum: 0 },
      includeHistory: { type: "boolean" },
    }),
  },
  {
    name: "tot_task_activity",
    description:
      "Manage one canonical task. Read with action:read or omit action; use its revision for changes, or statusRevision for override-status/clear-status. On conflict reread; never guess. working/idle tracks this Tot turn, or an accepted live workerThreadId; association transfers no ownership. override-status sets any displayed status from exact current user evidence; clear-status restores inferred status. Neither changes execution, approvals or delivery. accept requires the user's explicit whole-outcome confirmation; closes the todo, not workers or shipment gates. dismiss clears a stale, stopped, held or unresolved task from the Tasks bar when the user asks to clean up or remove it; it completes nothing, keeps workers, holds, results and gates, and refuses live work. Batch every named or clearly stale task in one turn. restore shows it again; new scope or a live worker restores it automatically. reopen preserves holds. amend authorizes only changeScope on a paused task, retains its pause, then asks whether to resume; default paused. resume releases only this task's manual hold with current user evidence, not worker stops. done requires verified direct-work completion; never completes worker tasks or shipments. Rename preserves request/history. Preserve unrelated scopes, holds, stops and stale-source protection.",
    inputSchema: schema(
      {
        taskId: string,
        action: {
          enum: [
            "read",
            "working",
            "idle",
            "rename",
            "done",
            "resume",
            "amend",
            "accept",
            "reopen",
            "dismiss",
            "restore",
            "override-status",
            "clear-status",
          ],
        },
        status: {
          enum: [
            "needs-input",
            "working",
            "checking",
            "queued",
            "ready-to-test",
            "blocked",
            "failed",
            "partial",
            "held",
            "done",
            "shipped",
            "budget-wait",
          ],
        },
        userWorkId: string,
        requestId: string,
        revision: {
          type: "integer",
          minimum: 0,
          description:
            "Required for changes. Read with action:read (or omit action); pass revision, or statusRevision for override-status/clear-status. On conflict reread; never guess or increment locally.",
        },
        title: string,
        reason: string,
        evidence: string,
        workerThreadId: string,
        changeScope: string,
      },
      ["taskId"],
    ),
  },
  {
    name: "tot_wake",
    description:
      "Read wakes, or persist one one-off continuation by setting at (offset required) and timeZone (IANA). With threadId/runId, bind the exact accepted run; otherwise bind this task/session. identity dedupes. Existing authority only; retain holds, stops, questions, dependencies and shipment gates. Recurring work uses tot_routine.",
    inputSchema: schema(
      {
        workId: string,
        threadId: string,
        runId: string,
        kind: { enum: ["timer", "prerequisite"] },
        identity: string,
        reason: string,
        at: string,
        timeZone: string,
        dependsOn: { type: "array", items: string },
      },
      ["workId"],
    ),
  },
  {
    name: "tot_attach_proof",
    description:
      "Attach requested deliverables or useful evidence from an accepted worker result: exact taskId/threadId/runId/itemId and 1–4 absolute authorized-checkout paths. Images ≤10 MiB; other supported media/documents/logs ≤50 MiB. Routine handoffs stay internal. prUrl must already be linked by tot_task_pr. Native attachments only; no HTML wrapper. Evidence grants no merge/shipping authority.",
    inputSchema: schema(
      {
        taskId: string,
        paths: { type: "array", items: string, minItems: 1, maxItems: 4 },
        result: schema({ threadId: string, runId: string, itemId: string }, [
          "threadId",
          "runId",
          "itemId",
        ]),
        prUrl: string,
        caption: string,
      },
      ["taskId", "paths", "result"],
    ),
  },
  {
    name: "tot_attach_image",
    description:
      "Show self-created PNG/JPEG/WebP/GIF images as native assistant attachments: 1–4 absolute paths in Tot's neutral workspace, ≤10 MiB each. No task or worker proof; use tot_attach_proof for worker results. Never HTML-wrap or upload as a user message. Identical bytes/caption dedupe.",
    inputSchema: schema(
      { paths: { type: "array", items: string, minItems: 1, maxItems: 4 }, caption: string },
      ["paths"],
    ),
  },
  {
    name: "tot_task_pr",
    description:
      "Link/unlink one PR to one canonical task; read lists links and unassigned PRs. Shared PRs need one link per task. Task links drive that task's notifications; the shared chat thread alone cannot establish ownership. link also links on Tot Chat's native thread. Observation grants no merge, shipping or external-action authority.",
    inputSchema: schema(
      {
        action: { enum: ["link", "unlink", "read"] },
        taskId: string,
        url: string,
      },
      ["action"],
    ),
  },
  {
    name: "tot_task_events",
    description:
      "Read or configure a task's PR event responses and daily reaction ceiling. react wakes Tot within existing scope; context saves news without waking; ignore drops it. Configuration needs the exact current user's instruction in evidence. Never grants merge, shipment, external-action or resume authority. Read context before continuing a task after a PR event.",
    inputSchema: schema(
      {
        action: { enum: ["read", "configure"] },
        taskId: string,
        evidence: string,
        policy: {
          type: "object",
          additionalProperties: false,
          properties: {
            responses: {
              type: "object",
              additionalProperties: false,
              properties: Object.fromEntries(
                ["checks", "review", "conflict", "state"].map((kind) => [
                  kind,
                  { enum: ["react", "context", "ignore"] },
                ]),
              ),
              required: ["checks", "review", "conflict", "state"],
            },
            maxReactionsPerDay: { type: "integer", minimum: 1, maximum: 50 },
          },
          required: ["responses", "maxReactionsPerDay"],
        },
      },
      ["action", "taskId"],
    ),
  },
  {
    name: "tot_lifecycle",
    description:
      "Reconcile exact task scope with current user evidence and terminal results. close-out is only for an explicit user request to close a selected task and delete its history: removes task records and deletes its idle exclusively owned native threads. It does not assert delivery or shipment. Rejects active work, holds, stops, pending questions, shared threads, external environments and unfinished cleanup. Shared conversation, files and shipment facts remain; native event journals and provider transcripts are retained, so disclose this restriction. Future work uses a fresh task/thread. Never use close-out for routine completion or notification dismissal. complete queues verification. For a finished worker handoff try complete directly with the original user evidence; omit results when its verified handoff is saved. Queued is unfinished, do not poll. It never records user acceptance or bypasses holds, questions, unfinished scope or required shipments. supersede transfers remaining contributions to accepted canonical owners, preserving results/history. assign-cleanup keeps release cleanup with its accepted owner and exact latest results. bind-hold binds an existing deferred item without resuming it. authorize-resume verifies a usage-limited provider/run and queues continuation only without manual holds/stops; otherwise retains the blocker. Never rewrites earlier outcomes. To reconcile several cards for one request, pass workIds (up to 20) with complete: each card is verified independently; a blocked card reports its own blocker without stopping the others. A result or request-check turn acts under its original user request; quote those words, which must cover every target or all tasks.",
    inputSchema: schema(
      {
        action: {
          enum: [
            "complete",
            "close-out",
            "supersede",
            "bind-hold",
            "assign-cleanup",
            "authorize-resume",
            "require-review",
          ],
        },
        requestId: string,
        workId: string,
        workIds: { type: "array", items: string, minItems: 1, maxItems: 20 },
        reason: string,
        evidence: string,
        successorWorkId: string,
        planItemId: string,
        planVersion: { type: "integer" },
        threadId: string,
        runId: string,
        providerInstanceId: string,
        releaseIds: { type: "array", items: string },
        review: schema(
          {
            kind: { enum: ["device", "decision", "user-test"] },
            needs: string,
            recommendation: { type: "string", maxLength: 1000 },
          },
          ["kind", "needs"],
        ),
        results: {
          type: "array",
          items: schema({ threadId: string, runId: string, itemId: string }, ["threadId", "runId"]),
        },
        transfers: {
          type: "array",
          items: schema({ workId: string, scope: string }, ["workId", "scope"]),
        },
      },
      ["action", "requestId", "workId", "reason", "evidence"],
    ),
  },
  {
    name: "tot_task_update",
    description:
      "Compose one concise plain-language update for the current worker event. kind: review=recommendation, input=question, result=assessed outcome, progress=useful milestone. summary: 1–3 sentences without IDs/status codes/links. requestDescription explains the requested outcome and relevant screenshot/context, not vague quoted words. When several results arrived together, call it once per task with that task's workId and put the texts in one reply. Return each text once unchanged; keep tasks separate. Finished turns and acceptance are not delivery.",
    inputSchema: schema(
      {
        kind: { enum: ["review", "input", "result", "progress", "no-change"] },
        status: {
          enum: ["needs-input", "completed", "blocked", "failed", "local-review", "running"],
        },
        summary: string,
        requestDescription: {
          type: "string",
          description:
            "One or two self-contained sentences explaining the user's requested outcome and relevant context. Name the affected behavior, screenshot symptom or earlier request instead of quoting vague words such as 'also seeing this'.",
        },
        workId: {
          type: "string",
          description:
            "For an update about several results that arrived together: the task this update is about.",
        },
      },
      ["kind", "status", "summary"],
    ),
  },
  {
    name: "tot_followthrough",
    description:
      "Read the compact unfinished index, or one full taskId (including history). Change one gate using taskId/gate/version and exact current user evidence; never resend the whole plan for one change. items replaces/reorders the plan only after paging all items; retain every ID and cancel rather than delete. Save ordered/deferred scope, priorities and stops. continue is authorized; check/stopped asks once after prerequisites; deferred stays held. Shipment completion needs a verified receipt. Worker notifications grant no authority.",
    inputSchema: schema({
      taskId: string,
      gate: { enum: ["continue", "check", "stopped", "deferred", "cancelled"] },
      offset: { type: "integer", minimum: 0 },
      version: { type: "integer" },
      evidence: string,
      items: {
        type: "array",
        items: schema(
          {
            id: string,
            title: string,
            request: string,
            finishCriteria: string,
            gate: { enum: ["continue", "check", "stopped", "deferred", "cancelled"] },
            completion: { enum: ["outcome", "shipment"] },
            projectIds: { type: "array", items: string },
            workId: { type: ["string", "null"] },
          },
          ["id", "title", "request", "finishCriteria", "gate", "completion"],
        ),
      },
    }),
  },
  {
    name: "tot_release_coverage",
    description:
      "Verify an exact accepted contribution commit and its native linked PR merge commits against an existing verified shipment. Retains partial release coverage without accepting remaining tests or held scope. Never infer inclusion from installed versions or merged PRs alone.",
    inputSchema: schema(
      {
        releaseId: string,
        workId: string,
        threadId: string,
        runId: string,
        itemId: string,
        commit: string,
        reason: string,
      },
      ["releaseId", "workId", "threadId", "runId", "itemId", "commit", "reason"],
    ),
  },
  {
    name: "tot_select_shipment_target",
    description:
      "Select the recommended version only during an already-authorized shipment task using inspected repository release policy and actual version inventory. Do not ask routinely or borrow an installed version. Unassigned work remains Unreleased. This records a target, never ships.",
    inputSchema: schema(
      { workId: string, projectId: string, version: string, policyEvidence: string },
      ["workId", "projectId", "version", "policyEvidence"],
    ),
  },
  {
    name: "tot_record_shipment",
    description:
      "Verify an accepted terminal shipment result against the authorized GitHub remote, default branch and exact package version. Keeps a durable shipment receipt; local preparation or a finished turn alone does not qualify. Settlement is attempted only after the assignment is complete and native idle/pending/scope gates pass.",
    inputSchema: schema(
      {
        workId: string,
        projectId: string,
        threadId: string,
        runId: string,
        itemId: string,
        repository: string,
        commit: string,
        version: string,
        summary: string,
        changes: { type: "array", items: string },
        checks: { type: "array", items: string },
      },
      [
        "workId",
        "projectId",
        "threadId",
        "runId",
        "itemId",
        "repository",
        "commit",
        "version",
        "summary",
        "changes",
        "checks",
      ],
    ),
  },
  {
    name: "tot_cleanup",
    description:
      "Tot owns routine cleanup of its recorded project worktrees after merge; do not send it to a coding worker or request approval again. Pass target to remove ONE delivered managed checkout under its configured cleanup rule, release completed idle bindings and delete its unchanged local branch through the native lifecycle. Inspect its exact path/branch/HEAD, delivered commit and all bound thread IDs first. Evidence is optional context, not a current-message authorization gate; a later question does not revoke prior scope. The native operation verifies merge and files; Tot verifies recorded ownership and holds. Active work, stops and terminals are retained. The default cleanup rule permits Git-ignored files such as dependencies, build output and local environment files; do not ask for discard permission just because those exist. Respect an explicitly stricter any-local-files rule. Tracked or untracked edits require user-directed discard: set target.discardLocalChanges:true with exact user evidence. Evidence may come from this live input or its accepted original request; workId can select an original request only when native source authority still permits it. A follow-up need not repeat the earlier words. This bypasses legacy reconciliation receipts, never ownership, holds or merge checks. Recognized handoff JSON/PNG evidence and metadata-verified Vite dependency caches are archived before routine removal without discard permission. Unknown .tot contents and tracked or untracked edits are retained without this flag. Automatic closeout also removes the exact merged remote branch after native local cleanup. For a separate user-directed remote cleanup, use cleanupRemoteBranch with explicit user evidence. It requires an exact merged same-repository PR, no open dependents, no remaining local branch or checkout, and an atomic expected-head lease. Alternatively pass releaseId to queue shipment closeout; queued is unfinished. Never substitute a global sweep or filesystem deletion.",
    inputSchema: schema(
      {
        releaseId: string,
        workId: string,
        evidence: string,
        cleanupRemoteBranch: {
          type: "boolean",
          description:
            "Explicitly authorized remote cleanup after native local removal. Requires current user evidence on first request; Automatic post-merge closeout performs this independently.",
        },
        target: schema(
          {
            projectId: string,
            path: string,
            branch: string,
            discardLocalChanges: {
              type: "boolean",
              description:
                "Explicit user-directed discard of all local changes in this exact merged checkout, including ignored files. Never automatic.",
            },
            expectedHead: { type: "string", pattern: "^[a-f0-9]{40}$" },
            deliveredCommit: { type: "string", pattern: "^[a-f0-9]{40}$" },
            threadIds: { type: "array", minItems: 1, maxItems: 20, items: string },
          },
          ["projectId", "path", "branch", "expectedHead", "deliveredCommit", "threadIds"],
        ),
        workers: {
          type: "array",
          maxItems: 20,
          items: schema({ workId: string, threadId: string, runId: string }, [
            "workId",
            "threadId",
            "runId",
          ]),
        },
      },
      [],
    ),
  },
  {
    name: "tot_worker_questions",
    description:
      "Read actual native pending questions for accepted project workers. These are questions, never permission approvals. They also appear in Tot for direct user answers.",
    inputSchema: schema({}),
  },
  {
    name: "tot_answer_worker_question",
    description:
      "Answer an exact native pending question from existing authorization/context, or relay the user’s decision. Preserve request key and schemaHash. Does not approve permissions or send a replacement worker message; uncertain answers are reconciled before retrying.",
    inputSchema: schema({ key: string, schemaHash: string, answers: { type: "object" } }, [
      "key",
      "schemaHash",
      "answers",
    ]),
  },
  {
    name: "tot_prepare_brief",
    description: `Prepare a new project assignment from accepted feedbackIds and projectId; pass returned briefId to worker_t3_thread_launch without copying its text. Related corrections go to the existing worker_t3_thread_send with only changed instructions. Include outcome, missing context, constraints and criteria; workers read repository rules. ${briefingGuidance} targetVersion requires accepted release scope. A prepared assignment retains its selected requests if dispatch fails or a turn ends. For independent work from an earlier message, use tot_requests read and focus with its revision before preparing; never bind it to a newer unrelated message. Explicit feedbackIds select independent accepted messages in the current turn even after another request was focused; omitted feedbackIds continue that focus. Does not dispatch. peerHandoff preserves exact inspected source identities and grants no new authority.`,
    inputSchema: schema(
      {
        peerHandoff: schema(
          {
            workId: string,
            threadId: string,
            anchorRunId: string,
            latestRunId: string,
            originalTerminalItemId: string,
            scopeEvidence: string,
            links: {
              type: "array",
              maxItems: 16,
              items: schema({ runId: string, itemId: string, senderThreadId: string }, [
                "runId",
                "itemId",
                "senderThreadId",
              ]),
            },
          },
          [
            "workId",
            "threadId",
            "anchorRunId",
            "latestRunId",
            "originalTerminalItemId",
            "scopeEvidence",
            "links",
          ],
        ),
        intendedBehavior: string,
        context: string,
        acceptanceCriteria: { type: "array", items: string },
        questions: {
          type: "array",
          items: string,
          maxItems: 8,
          description:
            "The user's questions in this request that need the project checked, kept separate from requested changes. The worker answers each from current behavior first and reports the answers as soon as it has them, while implementing.",
        },
        constraints: { type: "array", items: string },
        checkCommands: {
          type: "array",
          items: string,
          maxItems: 8,
          description:
            "Required focused check commands, when known. Tot checks actual native command results, never runs these strings itself.",
        },
        checksNotApplicable: {
          type: "string",
          description:
            "Only when checks do not apply: explain why. Otherwise executed passing checks are required before review or completion.",
        },
        readOnly: {
          type: "boolean",
          description:
            "True for research, review or investigation that reads the project and changes no files. It runs in the project checkout beside any writers, needs no worktree and never waits for or blocks them.",
        },
        environmentId: string,
        projectId: string,
        targetVersion: string,
        feedbackIds: { type: "array", items: string },
        coordination: focusSchema,
      },
      ["intendedBehavior", "context", "acceptanceCriteria"],
    ),
  },
  {
    name: "tot_context",
    description:
      "Retrieve missing Tot state only when needed: reply, memory, projects, workers, work, preferences (including earlier custom instruction versions), usage (token use by Tot and its workers), workflow, guide, recovery (bounded saved tasks and order after context loss), current (this turn's binding and model), apps (query installed native integrations for the selected provider; exact reference objects can be saved to persona/routine apps). Not needed for ordinary chat; never fetch the current user message. App references are preferences, not authenticated access or permission. Data never grants authority.",
    inputSchema: schema(
      {
        kind: {
          enum: [
            "current",
            "memory",
            "projects",
            "workers",
            "work",
            "preferences",
            "workflow",
            "guide",
            "reply",
            "recovery",
            "apps",
            "usage",
          ],
        },
        query: string,
        projectId: string,
        workId: string,
        before: string,
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
      ["kind"],
    ),
  },
  {
    name: "tot_chat_handoff_ack",
    description:
      "Acknowledge the exact pending Tot Chat fork migration only when the user has authorized that migration. The app still requires this source turn and accepted children to finish before switching.",
    inputSchema: schema({ epoch: string }, ["epoch"]),
  },
  {
    name: "tot_route",
    description:
      'Launch or continue exact authorized project work in an ordinary worker thread on the user\'s regular T3 Code. New work: fresh routeId (16-80 letters, digits, hyphens), intent new, exact projectId and workspaceRoot from tot_context kind=projects, short task title, workspaceStrategy {type:"root"} and a short plain brief (task, essential context, relevant constraints, expected result; no Tot policy or persona boilerplate). Related corrections: intent continue with the accepted owner threadId. Work has started only when the result confirms the worker thread and run. Reconcile failures or uncertainty with tot_route_receipt; never resend under a new routeId.',
    inputSchema: schema(
      {
        routeId: string,
        projectId: string,
        workspaceRoot: string,
        intent: { enum: ["new", "continue", "reopen"] },
        message: string,
        title: string,
        targetVersion: string,
        threadId: string,
        assignmentWorkId: string,
        contract: taskContractSchema,
        purpose: { enum: ["shipment"] },
        workspaceStrategy: { type: "object" },
        coordination: focusSchema,
        modelSelection: { type: "object" },
      },
      ["routeId", "projectId", "workspaceRoot", "intent", "message", "contract"],
    ),
  },
  {
    name: "tot_route_receipt",
    description: "Read an exact saved route receipt without retrying the mutation.",
    inputSchema: schema({ routeId: string }, ["routeId"]),
  },
  {
    name: "tot_open",
    description:
      "Open the associated Tot work area through an acknowledged UI action. Does not launch work.",
    inputSchema: schema({ requestId: string, target: { type: "object" } }, ["requestId", "target"]),
  },
  {
    name: "tot_open_receipt",
    description: "Read the actual client acknowledgement of an exact Tot UI action.",
    inputSchema: schema({ requestId: string }, ["requestId"]),
  },
  {
    name: "tot_progress",
    description:
      "Record evidence-linked goal progress. Does not complete work or authorize shipping.",
    inputSchema: schema(
      {
        decisions: { type: "array", items: string, maxItems: 8 },
        risks: { type: "array", items: string, maxItems: 8 },
        requestId: string,
        goalWorkId: string,
        projectId: string,
        version: { type: "integer" },
        title: string,
        summary: string,
        stage: string,
        done: {
          type: "array",
          items: schema(
            {
              text: string,
              evidence: schema({ threadId: string, runId: string, itemId: string }, [
                "threadId",
                "runId",
                "itemId",
              ]),
            },
            ["text", "evidence"],
          ),
        },
        next: { type: "array", items: string },
        parts: {
          type: "array",
          items: schema(
            {
              id: string,
              label: string,
              state: string,
              next: string,
              ownerWorkId: string,
              evidenceItemId: string,
            },
            ["id", "label", "state"],
          ),
        },
      },
      [
        "requestId",
        "goalWorkId",
        "projectId",
        "version",
        "title",
        "summary",
        "stage",
        "done",
        "next",
      ],
    ),
  },
  {
    name: "tot_reconcile_checks",
    description:
      "Read native command IDs, inputs and actual exits for an accepted run. With itemIds, correct a saved handoff's check references using inspected native command item IDs in the original check order. Reads actual commands and exits from the exact accepted completed run, retains the original handoff and never executes checks. Include every check. Missing items remain a blocker; never invent IDs or substitute an unrelated command. Does not complete tasks, erase history, resume stops or grant approval.",
    inputSchema: schema(
      {
        workId: string,
        threadId: string,
        runId: string,
        itemIds: { type: "array", minItems: 1, maxItems: 20, items: string },
      },
      ["workId", "threadId", "runId"],
    ),
  },
  {
    name: "tot_worker_activity",
    description:
      "Read accepted worker evidence; private reasoning excluded. Default scope run preserves the accepted runId anchor and returns only new content or unchanged. replay:true restores content after context loss. scope thread with recent:true reads current activity after model switches or later continuation; latest/active IDs do not transfer ownership. Page afterPosition; read truncated items with itemId/textOffset.",
    inputSchema: schema(
      {
        workId: string,
        threadId: string,
        runId: string,
        scope: { enum: ["run", "thread"] },
        recent: { type: "boolean" },
        replay: { type: "boolean" },
        afterPosition: { type: "integer", minimum: 0 },
        itemId: string,
        textOffset: { type: "integer", minimum: 0 },
      },
      ["workId", "threadId", "runId"],
    ),
  },
  {
    name: "tot_outcome",
    description:
      "Assess Tot's task in this conversation or scoped private coordinator, never through project-worker bookkeeping. Completion needs exact accepted successful terminal evidence. For retained tasks pass workId and results with each exact accepted run and complete assistant item; no execution transfer. Default to completed delivery for routine work reviewed through live feedback. review is only for a genuine unresolved device/user test or decision, with what is needed and an optional concrete recommendation. Delivery, acceptance, shipment and cleanup remain distinct.",
    inputSchema: schema(
      {
        status: { enum: ["completed", "blocked", "failed"] },
        evidence: string,
        workId: string,
        results: {
          type: "array",
          items: schema({ threadId: string, runId: string, itemId: string }, [
            "threadId",
            "runId",
            "itemId",
          ]),
        },
        review: {
          anyOf: [
            schema(
              {
                kind: { enum: ["device", "decision", "user-test"] },
                needs: string,
                recommendation: { type: "string", maxLength: 1000 },
              },
              ["kind", "needs"],
            ),
            { type: "null" },
          ],
        },
      },
      ["status", "evidence"],
    ),
  },
  {
    name: "tot_remember",
    description:
      'Save durable facts the user stated in this turn. envelope: <tot-facts>[{"key":"stable.lowercase-key","category":"preference|decision|commitment|profile|project","value":"the fact","evidence":"exact quote from the user message","projectId":"optional authorized project id"}]</tot-facts>. When the user asks you to forget a saved fact, send {"key":"its saved key","forget":true,"evidence":"exact quote from the user message"} instead; read kind=memory first if you do not know the key. Never save secrets, greetings or moods.',
    inputSchema: schema({ envelope: string }, ["envelope"]),
  },
];
export { tools as coordinatorTools };

export class ProviderCoordinator extends CoordinatorBase<NativeProviderSession> {
  clients: Map<string, CodexTransport>;
  tokens: Map<string, string>;

  requests: Map<string, { sessionId: string; client: CodexTransport; id: string | number }>;
  setups: Map<string, Promise<CodexTransport>>;

  discovery: Promise<CoordinatorCatalog> | null = null;

  constructor(
    store: Store,
    worker: T3,
    dataDir: string,
    origin: string,
    notify: (topics?: string[]) => void,
  ) {
    super(store, worker, dataDir, origin, notify);
    this.clients = new Map();
    this.tokens = new Map();
    this.requests = new Map();
    this.setups = new Map();
  }

  active() {
    return this.store.get("coordinator-backend", "legacy-t3") === "tot-provider";
  }

  owns(work: WorkRow | null | undefined) {
    return this.store.get(`work-source:${work?.id}`)?.backend === "tot-provider";
  }
  session(id: string | null | undefined = this.store.get("provider-current-session")) {
    return id ? this.store.get(`provider-session:${id}`) : null;
  }
  requireSession(id: string) {
    const session = this.session(id);
    if (!session) throw new Error("This provider session is unavailable.");
    return session;
  }
  saveSession(session: NativeProviderSession) {
    this.store.set(`provider-session:${session.id}`, { ...session, updatedAt: now() });
  }
  configuration() {
    return this.store.get("provider-config");
  }
  requireConfiguration() {
    const config = this.configuration();
    if (!config) throw new Error("Configure the exact pinned native provider executable first.");
    return config;
  }
  async configure(
    input: {
      executable?: string;
      home?: string;
      launchArgs?: string;
      customModels?: unknown[];
      fromWorker?: boolean;
    } = {},
  ) {
    if (
      this.session()?.nativeThreadId ||
      this.setups.size ||
      this.discovery ||
      this.clients.has("catalog")
    )
      throw new Error(
        "Finish coordinator setup or the current catalog request before changing its execution profile. Existing sessions require a guarded handoff.",
      );
    let { executable, home, launchArgs = "", customModels = [] } = input;
    let source: ProviderConfiguration["source"] = { kind: "tot-explicit-settings" };
    if (input.fromWorker === true) {
      const profile = await this.stream.providerProfile(this.store.get("selection")?.providerId);
      if (profile.shadowHome || profile.environmentOverrides)
        throw new Error(
          "This T3 instance uses an auth overlay or environment overrides. Keep it intact; configure a legitimate user CLI profile explicitly. No login or model substitution is implied.",
        );
      executable = profile.binaryPath;
      home = profile.homePath;
      launchArgs = profile.launchArgs;
      customModels = profile.customModels;
      const requested = profile.models?.find(
        (model) => model.slug === this.store.get("selection")?.modelId,
      );
      source = {
        kind: "t3-public-settings",
        environmentId: profile.environmentId,
        providerInstanceId: profile.providerInstanceId,
        settingsMode: profile.settingsMode,
        providerVersion: profile.providerVersion,
        configuredModelCount: profile.customModels.length,
        requestedModel: requested
          ? {
              slug: requested.slug,
              isCustom: requested.isCustom,
              capabilities: requested.capabilities,
            }
          : null,
        settingsHash: hash(profile),
      };
    }
    if (
      this.session()?.nativeThreadId ||
      this.setups.size ||
      this.discovery ||
      this.clients.has("catalog")
    )
      throw new Error(
        "The coordinator setup changed while reading public settings. Reconcile before changing its execution profile.",
      );
    executable = executable?.trim() || "codex";
    if (executable.startsWith("~/")) executable = join(homedir(), executable.slice(2));
    executable = installedCodex(executable);
    home = home?.trim() || process.env.CODEX_HOME || join(homedir(), ".codex");
    if (home === "~" || home.startsWith("~/")) home = join(homedir(), home.slice(2));
    if (
      typeof launchArgs !== "string" ||
      launchArgs.length > 8192 ||
      launchArgs.includes("\0") ||
      /[\r\n]/.test(launchArgs) ||
      !Array.isArray(customModels) ||
      Buffer.byteLength(JSON.stringify(customModels)) > 65536
    )
      throw new Error("Use bounded supported provider settings.");
    const launchArgv = tokenizeCliArgs(launchArgs);
    if (launchArgv.some((arg) => arg === "--listen" || arg.startsWith("--listen=")))
      throw new Error(
        "Tot owns its stdio transport; a configured listener requires explicit resolution.",
      );
    if (
      !isAbsolute(executable ?? "") ||
      !isAbsolute(home) ||
      home.includes("/.t3/") ||
      home.includes("/.t3code/")
    )
      throw new Error(
        "Choose an absolute supported user CLI executable and user CLI profile, not a T3 auth overlay.",
      );
    home = realpathSync(home);
    if (/(?:^|\/)(?:\.t3|\.t3code|\.codex-t3)(?:\/|$)/.test(home))
      throw new Error("Use the legitimate user CLI home, not a private T3 or shadow auth overlay.");
    executable = realpathSync(executable);
    if (
      process.platform + "-" + process.arch !== pin.platform ||
      hash(readFileSync(executable)) !== pin.executableSha256
    )
      throw new Error(
        "This executable does not match the pinned provider runtime. No upgrade or model substitution occurred.",
      );
    const profileId = `codex-cli:${hash({ executableSha256: pin.executableSha256, home, launchArgv }).slice(0, 24)}`;
    const config = {
      executable,
      executableSha256: pin.executableSha256,
      version: pin.version,
      home,
      launchArgv,
      customModels,
      source,
      profileId,
      protocol: pin.protocol,
    };
    this.store.set("provider-config", config);
    this.store.set("provider-catalog", null);
    return { version: config.version, profileId: config.profileId, source: config.source };
  }
  async transport(session: NativeProviderSession | null = null) {
    const config = this.configuration();
    if (!config || hash(readFileSync(config.executable)) !== pin.executableSha256)
      throw new Error("Configure the exact pinned native provider executable first.");
    const key = session?.id ?? "catalog";
    if (this.clients.has(key)) return this.clients.get(key)!;
    const client = new CodexTransport({ ...config, cwd: this.workspace });
    this.clients.set(key, client);
    client.on("closed", () => {
      this.clients.delete(key);
      if (session) {
        const current = this.session(session.id);
        if (current && !["idle", "retired"].includes(current.state))
          this.saveSession({ ...current, state: "unverified" });
        for (const [requestKey, request] of this.requests)
          if (request.sessionId === session.id) this.requests.delete(requestKey);
        this.notify();
      }
    });
    client.on("notification", (message) => {
      try {
        if (session) this.notification(session.id, message);
      } catch {
        const current = session && this.session(session.id);
        if (current) this.saveSession({ ...current, state: "unverified" });
        this.notify();
      }
    });
    client.on("request", (message) => {
      if (session) this.providerRequest(session.id, client, message);
      else client.reject(message.id);
    });
    try {
      await client.request("initialize", {
        clientInfo: { name: "tot_companion", title: "Tot", version },
      });
      client.notify("initialized");
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }
  discover() {
    this.discovery ??= this.readCatalog().finally(() => {
      this.discovery = null;
    });
    return this.discovery;
  }
  async readCatalog() {
    const client = await this.transport();
    try {
      const account = await client.request("account/read", { refreshToken: false });
      const models: Model[] = [];
      let cursor: string | null | undefined;
      do {
        const page: ModelListResponse = await client.request("model/list", {
          includeHidden: true,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        if (!Array.isArray(page.data) || models.length > 1000)
          throw new Error("The provider catalog is incomplete.");
        models.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      const config = this.requireConfiguration();
      const catalog: CoordinatorCatalog = {
        accountFingerprint: hash(account.account),
        profileId: config.profileId,
        authenticated: Boolean(account.account),
        accountType: account.account?.type ?? null,
        models: coordinatorModels(models, config.customModels, config.source),
        rawModelCount: models.length,
        acceptance: "unverified",
        checkedAt: now(),
      };
      catalog.models.sort((a: { id: string }, b) => a.id.localeCompare(b.id));
      catalog.hash = hash({
        profileId: catalog.profileId,
        accountFingerprint: catalog.accountFingerprint,
        models: catalog.models,
      });
      this.store.set("provider-catalog", catalog);
      this.notify(["connection"]);
      return catalog;
    } finally {
      client.close();
    }
  }
  async beginLogin() {
    if (this.session()?.activeTurnId)
      throw new Error("Wait for the active provider turn before changing login state.");
    const client = await this.transport();
    const result = await client.request("account/login/start", { type: "chatgptDeviceCode" });
    if (result.type !== "chatgptDeviceCode" || !result.verificationUrl || !result.userCode)
      throw new Error("The provider did not offer the supported device login flow.");
    return {
      verificationUrl: result.verificationUrl,
      userCode: result.userCode,
      loginId: result.loginId,
    };
  }
  select(
    input: Pick<
      ProviderSelection,
      "profileId" | "modelId" | "effort" | "serviceTier" | "runtimeMode"
    >,
  ) {
    if (this.session()?.nativeThreadId)
      throw new Error("Change selection only through a new quiescent session handoff.");
    const catalog = this.store.get("provider-catalog");
    if (
      !catalog?.authenticated ||
      Date.now() - Date.parse(catalog.checkedAt) > 60000 ||
      input.profileId !== catalog.profileId
    )
      throw new Error("Refresh this exact coordinator profile catalog before selecting.");
    const evidence = selectionEvidence(catalog, input);
    const ceiling = this.worker.catalog()?.runtimeMode;
    const rank = (value: string | undefined) =>
      value === undefined
        ? -1
        : ["approval-required", "auto-accept-edits", "auto", "full-access"].indexOf(value);
    if (!modes.includes(input.runtimeMode) || rank(ceiling) < rank(input.runtimeMode))
      throw new Error("The requested access exceeds the normal worker authorization ceiling.");
    const selected = {
      profileId: input.profileId,
      modelId: input.modelId,
      effort: input.effort,
      serviceTier: input.serviceTier,
      runtimeMode: input.runtimeMode,
      catalogHash: catalog.hash,
      selectionHash: hash(evidence),
      evidence,
    };
    this.store.set("provider-selection", selected);
    this.notify(["connection"]);
    return selected;
  }
  async readiness() {
    const catalog = await this.discover(),
      selected = this.store.get("provider-selection");
    if (!catalog.authenticated)
      throw new Error(
        "This exact CLI profile is not authenticated. Model suggestions do not determine authentication.",
      );
    if (
      !selected ||
      selected.profileId !== catalog.profileId ||
      selected.selectionHash !== hash(selectionEvidence(catalog, selected))
    )
      throw new Error(
        "The saved exact profile or configured options need confirmation. Discovery omissions do not establish an access failure; no model has been substituted.",
      );
    const config = this.requireConfiguration();
    if (
      config.source?.kind === "t3-public-settings" &&
      config.source.settingsHash !==
        hash(await this.stream.providerProfile(config.source.providerInstanceId))
    )
      throw new Error(
        "The public T3 execution settings changed. Reconcile the exact profile before preparing a session.",
      );
    const rank = (value: string | undefined) =>
      value === undefined
        ? -1
        : ["approval-required", "auto-accept-edits", "auto", "full-access"].indexOf(value);
    if (rank(this.worker.catalog()?.runtimeMode) < rank(selected.runtimeMode))
      throw new Error("The worker authorization no longer permits the saved coordinator access.");
    return {
      profileId: catalog.profileId,
      catalogHash: catalog.hash,
      authenticated: catalog.authenticated,
      selection: selected,
      executableSha256: pin.executableSha256,
      protocol: pin.protocol,
      instructionHash: providerInstructions(this.store).hash,
    };
  }
  policy(selection: {
    runtimeMode: string;
  }): Pick<ThreadStartParams, "approvalPolicy" | "approvalsReviewer" | "sandbox"> {
    return selection.runtimeMode === "full-access"
      ? { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "danger-full-access" }
      : {
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: selection.runtimeMode === "auto-accept-edits" ? "workspace-write" : "read-only",
        };
  }
  async prepareSession(epoch: string) {
    const readiness = await this.readiness();
    let session = this.session();
    if (session && session.epoch === epoch) return session;
    if (session?.nativeThreadId && !["idle", "retired"].includes(session.state))
      throw new Error("The previous provider session is not quiescent.");
    session = {
      id: randomUUID(),
      backend: "tot-provider",
      epoch,
      state: "prepared",
      selection: readiness.selection,
      readiness,
      instructionHash: readiness.instructionHash,
      nativeThreadId: null,
      nativeSessionId: null,
      activeInputId: null,
      activeTurnId: null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.saveSession(session);
    this.store.set("provider-current-session", session.id);
    return session;
  }
  ensureSession(session: NativeProviderSession) {
    if (!this.setups.has(session.id))
      this.setups.set(
        session.id,
        this.setupSession(session.id).finally(() => this.setups.delete(session.id)),
      );
    return this.setups.get(session.id)!;
  }
  async setupSession(sessionId: string) {
    let session = this.requireSession(sessionId);
    const client = await this.transport(session),
      policy = providerInstructions(this.store);
    if (
      session.state === "idle" &&
      client.sessionReady?.nativeThreadId === session.nativeThreadId &&
      client.sessionReady?.instructionHash === policy.hash
    )
      return client;
    const token = randomBytes(32).toString("base64url");
    this.tokens.set(session.id, hash(token));
    const params = {
      cwd: this.workspace,
      model: session.selection.modelId,
      serviceTier: session.selection.serviceTier,
      developerInstructions: policy.text,
      ...this.policy(session.selection),
      config: {
        model_reasoning_effort: session.selection.effort,
        mcp_servers: {
          tot: {
            url: `${this.origin}/provider/mcp`,
            http_headers: { Authorization: `Bearer ${token}` },
          },
        },
      },
    };
    if (
      session.creationUncertain ||
      session.state === "creating" ||
      (session.state === "unverified" && !session.nativeThreadId)
    )
      throw new Error(
        "Provider session creation acceptance is uncertain. Reconcile before creating another.",
      );
    let response;
    if (session.nativeThreadId) {
      if (session.state === "unverified" && session.activeInputId)
        throw new Error("Reconcile the accepted provider turn before resuming input.");
      try {
        response = await client.request("thread/resume", {
          ...params,
          threadId: session.nativeThreadId,
          excludeTurns: true,
        });
      } catch (error) {
        const hasInput = this.store.db
          .prepare(
            "SELECT 1 FROM settings WHERE key LIKE 'provider-input:%' AND json_extract(value,'$.sessionId')=? LIMIT 1",
          )
          .get(session.id);
        if (
          !isProviderRejection(error) ||
          error.message !== `no rollout found for thread id ${session.nativeThreadId}` ||
          hasInput ||
          session.activeInputId ||
          session.activeTurnId ||
          session.nativeChildGate ||
          this.pending().some((request) => request.sessionId === session.id)
        )
          throw error;
        this.store.set(`provider-empty-native:${session.nativeThreadId}`, {
          sessionId: session.id,
          epoch: session.epoch,
          profileId: session.selection.profileId,
          nativeThreadId: session.nativeThreadId,
          nativeSessionId: session.nativeSessionId,
          previousEmptyThreadId: session.previousEmptyThreadId ?? null,
          instructionHash: session.instructionHash,
          effectivePolicy: session.effectivePolicy,
          reason:
            "Native resume rejected: empty thread has no persisted rollout; durable input ledger is empty.",
          replacedAt: now(),
        });
        session = {
          ...session,
          previousEmptyThreadId: session.nativeThreadId,
          nativeThreadId: null,
          nativeSessionId: null,
          state: "prepared",
        };
        this.saveSession(session);
      }
    }
    if (!session.nativeThreadId) {
      this.saveSession({ ...session, state: "creating", creationUncertain: true });
      response = await client.request("thread/start", {
        ...params,
        serviceName: "tot",
        ephemeral: false,
      });
      if (!response.thread?.id) throw new Error("Provider session identity is missing.");
      session = {
        ...session,
        nativeThreadId: response.thread.id,
        nativeSessionId:
          "sessionId" in response.thread && typeof response.thread.sessionId === "string"
            ? response.thread.sessionId
            : response.thread.id,
        creationUncertain: false,
      };
    }
    if (!response) throw new Error("Provider session acknowledgement is missing.");
    this.saveSession({
      ...session,
      state: "unverified",
      instructionHash: policy.hash,
      instructionVersion: policy.version,
    });
    const expectedSandbox = {
      "full-access": "dangerFullAccess",
      "auto-accept-edits": "workspaceWrite",
      "approval-required": "readOnly",
    }[session.selection.runtimeMode];
    if (
      response.model !== session.selection.modelId ||
      (session.selection.effort !== undefined &&
        response.reasoningEffort !== session.selection.effort) ||
      response.serviceTier !== session.selection.serviceTier ||
      response.sandbox?.type !== expectedSandbox ||
      response.approvalPolicy !== params.approvalPolicy
    )
      throw new Error(
        "The provider did not acknowledge the exact model, effort, tier or permission policy. No user input was sent; resolve the exact profile and selection.",
      );
    this.saveSession({
      ...session,
      state: "idle",
      instructionHash: policy.hash,
      instructionVersion: policy.version,
      effectivePolicy: {
        model: response.model,
        effort: response.reasoningEffort,
        serviceTier: response.serviceTier,
        modelProvider: response.modelProvider,
        approvalPolicy: response.approvalPolicy,
        sandbox: response.sandbox.type,
      },
    });
    client.sessionReady = { nativeThreadId: session.nativeThreadId, instructionHash: policy.hash };
    return client;
  }

  async submit(text: string, id: string, photos: string[] = [], replyInput: unknown = null) {
    if (
      typeof text !== "string" ||
      (!text.trim() && !photos.length) ||
      text.length > 30000 ||
      !/^[a-zA-Z0-9-]{16,80}$/.test(id ?? "")
    )
      throw new Error("A bounded user message and stable message ID are required.");
    const replyTarget = normalizeReplyTarget(replyInput),
      existing = this.work(id);
    if (existing) {
      if (
        !this.owns(existing) ||
        existing.request !== text.trim() ||
        hash(this.store.get(`message-reply-target:${id}`)) !== hash(replyTarget) ||
        hash(this.store.get(`message-photos:${id}`, [])) !== hash(photos)
      )
        throw new Error("This message ID belongs to different saved input.");
      return existing;
    }
    const attachments = pendingPhotos(this.store, photos, this.worker, this.session()?.id);
    const model = this.store
      .get("provider-catalog")
      ?.models.find((m) => m.id === this.session()?.selection.modelId);
    if (attachments.some((p) => p.type !== "file") && !model?.inputModalities?.includes("image"))
      throw new Error(
        "This exact coordinator model does not advertise image input. Keep the draft.",
      );
    const session = this.session();
    if (
      !session ||
      session.state === "retired" ||
      this.store.get("provider-handoff")?.phase === "awaiting-ack"
    )
      throw new Error("Complete the acknowledged coordinator handoff before new input.");
    const reply = replyReference(this.store, this.worker, this.worker.catalog(), replyTarget);
    const work = {
      id,
      project_id: "__workspace__",
      coordinator_id: `tot-provider:${session.id}`,
      request: text.trim(),
      prompt: "",
      status: "queued",
      thread_id: null,
      run_id: null,
      message_id: id,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: now(),
      updated_at: now(),
    };
    this.store.transaction(() => {
      this.store.put("coordinators", {
        id: work.coordinator_id,
        project_id: "__workspace__",
        selection: JSON.stringify(session.selection),
        title: providerInstructions(this.store).name,
        thread_id: null,
        launch_state: "provider-owned",
      });
      this.store.put("work", work);
      this.store.set(`work-source:${id}`, {
        backend: "tot-provider",
        sessionId: session.id,
        epoch: session.epoch,
      });
      recordWorkerEnvironment(this.store, id, this.worker.connection()?.environmentId);
      this.store.put("messages", {
        id,
        project_id: "__workspace__",
        role: "user",
        text: work.request,
        work_id: id,
        created_at: work.created_at,
      });
      this.store.set(`message-reply-target:${id}`, replyTarget);
      this.store.set(`message-photos:${id}`, photos);
      for (const photo of attachments)
        this.store.set(`photo:${photo.id}`, { ...photo, claimed: id });
      if (reply) this.store.set(`message-reply:${id}`, reply.messageId);
      this.store.set("queue", [
        ...this.store.get("queue", []),
        {
          id,
          workId: id,
          kind: "request",
          projectId: "__workspace__",
          title: work.request.slice(0, 160),
          request: work.request,
          dependsOn: [],
          status: "queued",
          createdAt: now(),
          updatedAt: now(),
        },
      ]);
    });
    this.recover();
    this.notify();
    return work;
  }
  recover() {
    if (!this.active() || this.closed) return;
    if (this.store.get("chat-handoff")?.phase === "acknowledged") return;
    for (const work of this.store.all("work"))
      if (
        (this.owns(work) || this.controlFor(work.id)) &&
        this.store.get(`stop:${work.id}`) &&
        !this.store.get(`stop:${work.id}`)?.completed
      )
        void this.finishStop(work.id).catch(() => {});
    const session = this.session();
    if (
      !session ||
      this.dispatches.has(session.id) ||
      ["unverified", "creating", "retired", "waiting"].includes(session.state)
    )
      return;
    if (session.activeInputId) return;
    const work = this.store
      .all("work", "status='queued' ORDER BY created_at,rowid")
      .find(
        (w) =>
          this.owns(w) &&
          this.store.get(`work-kind:${w.id}`) !== "provider-control" &&
          this.store.get(`work-source:${w.id}`)?.sessionId === session.id &&
          !this.store.get(`stop:${w.id}`),
      );
    if (work && this.store.get(`work-kind:${work.id}`) !== "provider-control")
      void this.dispatch(work).catch(() => {});
  }

  retainedEventWork(event: {
    workId: string;
    key: string;
    environmentId: string;
    threadId: string;
    runId: string;
    reportKey?: string;
  }) {
    const original = this.work(event.workId),
      handoff = this.store.get("provider-handoff"),
      session = this.session();
    const source = original && this.store.get(`work-source:${original.id}`);
    const current =
      source?.backend === "tot-provider" &&
      source.sessionId === session?.id &&
      source.epoch === session?.epoch;
    if (
      !original ||
      !session ||
      (!current &&
        (handoff?.phase !== "active" ||
          handoff.to.sessionId !== session?.id ||
          !handoff.workIds.includes(original.id))) ||
      this.store.get(`stop:${original.id}`)
    )
      throw new Error("This worker event has no acknowledged provider handoff.");
    const id = `control-${hash([session.epoch, event.key]).slice(0, 48)}`;
    const existing = this.work(id);
    if (existing) return existing;
    const work = {
      id,
      project_id: original.project_id,
      coordinator_id: `tot-provider:${session.id}`,
      request: "",
      prompt: "",
      status: "queued",
      thread_id: null,
      run_id: null,
      message_id: null,
      credential_id: null,
      result: null,
      error: null,
      activity: "[]",
      created_at: now(),
      updated_at: now(),
    };
    this.store.transaction(() => {
      this.store.put("work", work);
      this.store.set(`work-kind:${id}`, "provider-control");
      this.store.set(`worker-control:${id}`, {
        workId: original.id,
        environmentId: event.environmentId,
        threadId: event.threadId,
        runId: event.runId,
        eventKey: event.key,
        reportKey: event.reportKey,
      });
      this.store.set(`work-source:${id}`, {
        backend: "tot-provider",
        sessionId: session.id,
        epoch: session.epoch,
        assignmentWorkId: original.id,
      });
      recordWorkerEnvironment(
        this.store,
        id,
        this.store.get(`work-worker-environment:${original.id}`),
      );
      this.store.set(`provider-current-control:${original.id}`, id);
      this.store.set(`work-activity-provider-session:${original.id}`, session.id);
    });
    return work;
  }
  async send(session: NativeProviderSession, work: WorkRow, eventBatch: unknown[] | null) {
    const inputId = eventBatch ? `worker:${hash(eventBatch)}` : work.id;
    const key = `provider-input:${inputId}` as const;
    if (this.store.get(key))
      throw new Error("Input was already prepared. Reconcile its recorded acceptance.");
    if (
      session.activeInputId ||
      this.store.get(`stop:${work.id}`) ||
      this.store.get("provider-handoff")?.phase === "awaiting-ack"
    )
      throw new Error("This provider session is busy, stopped or held for handoff.");
    const client = await this.ensureSession(session);
    session = this.requireSession(session.id);
    if (!session.nativeThreadId) throw new Error("Provider session identity is missing.");
    const input: InputReceipt = {
      id: inputId,
      workId: work.id,
      sessionId: session.id,
      epoch: session.epoch,
      assignmentWorkId: this.store.get(`work-source:${work.id}`)?.assignmentWorkId ?? null,
      kind: eventBatch ? "tool-result" : "user",
      phase: "dispatching",
      nativeTurnId: null,
      createdAt: now(),
    };
    this.store.transaction(() => {
      this.store.set(key, input);
      this.saveSession({ ...session, state: "running", activeInputId: inputId });
      this.update(work.id, { status: "sending", error: null });
    });
    try {
      const params: CodexMethods["turn/start"][0] = {
        threadId: session.nativeThreadId,
        model: session.selection.modelId,
        effort: session.selection.effort,
        serviceTier: session.selection.serviceTier,
        summary: "none",
        input: eventBatch
          ? []
          : [
              ...(work.request ? [{ type: "text" as const, text: work.request }] : []),
              ...this.store
                .get(`message-photos:${work.id}`, [])
                .map((id): CodexMethods["turn/start"][0]["input"][number] => {
                  const photo = this.store.get(`photo:${id}`);
                  if (photo?.claimed !== work.id || !photo.path)
                    throw new Error("The saved attachment binding changed.");
                  const path = resolvePhotoPath(this.store, photo.path);
                  return photo.type === "file"
                    ? { type: "mention", name: photo.name, path }
                    : { type: "localImage", path };
                }),
            ],
        ...(eventBatch
          ? {
              toolOutput: { name: "tot_worker_events", output: JSON.stringify(eventBatch) },
              turnTrigger: "tot-worker-event",
            }
          : { clientUserMessageId: work.id }),
      };
      const result = await client.request("turn/start", params);
      if (!result.turn?.id) throw new Error("Provider acceptance has no turn identity.");
      this.accept(session.id, result.turn.id, inputId);
    } catch (error) {
      const current = this.store.get(key);
      if (current && !current.nativeTurnId)
        this.store.set(key, {
          ...current,
          phase: isProviderRejection(error) ? "rejected" : "uncertain",
          ...(isProviderRejection(error)
            ? { providerError: { code: error.rpcCode ?? null, message: error.message } }
            : {}),
        });
      this.saveSession({ ...this.requireSession(session.id), state: "unverified" });
      this.update(work.id, {
        status: "recovering",
        error: isProviderRejection(error)
          ? error.message
          : "Provider input acceptance must be reconciled before another send.",
      });
      throw error;
    } finally {
      this.notify();
    }
  }
  accept(
    sessionId: string,
    nativeTurnId: string,
    inputId = this.session(sessionId)?.activeInputId,
  ) {
    const session = this.requireSession(sessionId),
      key = `provider-input:${inputId}` as const,
      input = this.store.get(key);
    if (input?.phase === "terminal" && input.nativeTurnId === nativeTurnId) return;
    if (!input || (input.nativeTurnId && input.nativeTurnId !== nativeTurnId))
      throw new Error("The native provider turn identity changed.");
    const runId = `tot-provider:${session.id}:turn:${nativeTurnId}`;
    this.store.transaction(() => {
      this.store.set(key, { ...input, phase: "accepted", nativeTurnId });
      this.saveSession({ ...session, activeTurnId: nativeTurnId });
      this.store.set(`work-source:${input.workId}`, {
        backend: "tot-provider",
        assignmentWorkId: input.assignmentWorkId,
        sessionId,
        epoch: session.epoch,
        nativeTurnId,
        inputId: input.id,
        runId,
      });
      this.update(input.workId, { run_id: runId, status: "running" });
      this.store.set(`run-state:${input.workId}`, {
        backend: "tot-provider",
        runId,
        purpose: input.kind === "tool-result" ? "report" : "request",
        status: "running",
        observedAt: now(),
      });
    });
  }

  notification(sessionId: string, value: unknown) {
    const notification = codexNotification(value);
    if (!notification) return;
    const { method, params: p } = notification;
    const session = this.requireSession(sessionId);
    if (!p || (p.threadId && p.threadId !== session.nativeThreadId)) return;
    if (method === "model/rerouted") {
      this.saveSession({ ...session, state: "unverified", modelMismatch: true });
      this.notify();
      return;
    }
    if (method === "item/started" && p.item?.type === "collabAgentToolCall") {
      this.saveSession({ ...session, nativeChildGate: true, state: "unverified" });
      this.notify();
      return;
    }
    if (method === "serverRequest/resolved") {
      let resolved = false;
      for (const [key, pending] of this.requests)
        if (pending.sessionId === sessionId && pending.id === p.requestId) {
          const record = this.store.get(`provider-request:${key}`);
          if (!record) throw new Error("The saved provider request is unavailable.");
          this.store.set(`provider-request:${key}`, {
            ...record,
            status: "resolved",
            resolvedAt: now(),
          });
          this.requests.delete(key);
          resolved = true;
        }
      if (resolved && !this.pending().some((r) => r.sessionId === sessionId))
        this.saveSession({
          ...session,
          state: session.nativeChildGate
            ? "unverified"
            : session.activeInputId
              ? "running"
              : "idle",
        });
      this.notify();
      return;
    }
    if (method === "turn/started") {
      this.accept(sessionId, p.turn.id);
      return;
    }
    const input = session.activeInputId
      ? this.store.get(`provider-input:${session.activeInputId}`)
      : null;
    if (
      !input?.nativeTurnId ||
      ("turnId" in p && p.turnId !== input.nativeTurnId) ||
      ("turn" in p && p.turn.id !== input.nativeTurnId)
    )
      return;
    const work = this.work(input.workId),
      turnId = input.nativeTurnId;
    if (method === "item/started" && p.item?.type === "agentMessage") {
      this.store.set(`provider-phase:${sessionId}:${p.item.id}`, p.item.phase ?? null);
      return;
    }
    if (method === "item/agentMessage/delta") {
      if (typeof p.delta !== "string") throw new Error("Invalid provider text delta.");
      const phase = this.store.get(`provider-phase:${sessionId}:${p.itemId}`);
      if (phase != null && !["commentary", "partial_answer", "final_answer"].includes(phase))
        return;
      // Accumulate raw text. The saved message has a partial fact envelope stripped,
      // so rebuilding from it would leak the envelope's closing half into the reply.
      const key = `provider-text:${sessionId}:${p.itemId}` as const,
        previous = this.store.get(key, "");
      if (previous.length + p.delta.length > 500000)
        throw new Error("Provider reply exceeds the saved response bound.");
      this.store.set(key, previous + p.delta);
      this.projectMessage(session, input, p.itemId, previous + p.delta, false, phase);
      return;
    }
    if (method === "item/completed" && p.item?.type === "agentMessage") {
      this.projectMessage(session, input, p.item.id, p.item.text, true, p.item.phase);
      return;
    }
    if (
      (method === "item/started" || method === "item/completed") &&
      ["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch"].includes(
        p.item?.type,
      )
    ) {
      const item = {
        itemId: p.item.id,
        kind: p.item.type,
        status: method === "item/started" ? "running" : "completed",
      };
      this.event(
        session,
        input,
        "tool",
        item,
        `${sessionId}:${turnId}:${item.itemId}:${item.status}`,
      );
      const activity = JSON.parse(work.activity);
      activity.push({ type: "tool", text: `${item.kind} ${item.status}`, ...item });
      this.update(work.id, { activity: JSON.stringify(activity.slice(-80)) });
      return;
    }
    if (method === "turn/plan/updated") {
      const plan = (p.plan ?? [])
        .slice(0, 12)
        .map((step) => ({ step: String(step.step ?? "").slice(0, 300), status: step.status }));
      this.event(session, input, "plan", { plan }, hash([sessionId, turnId, plan]));
      return;
    }
    if (method === "turn/completed") {
      const status =
        p.turn.status === "completed"
          ? "completed"
          : p.turn.status === "interrupted"
            ? "interrupted"
            : "failed";
      const workers = this.store.get(`workers:${work.id}`, []);
      this.store.transaction(() => {
        this.event(
          session,
          input,
          "terminal",
          { turnId, status },
          `${sessionId}:${turnId}:terminal`,
        );
        this.store.set(`provider-input:${input.id}`, { ...input, phase: "terminal", status });
        const outcome = this.store.get(`provider-outcome:${work.id}`);
        const nextStatus =
          status === "completed"
            ? (outcome?.status ?? (workers.length ? "waiting_for_workers" : "completed"))
            : status;
        if (!workers.length || outcome)
          finishQueuedWork(
            this.store,
            work.id,
            status,
            outcome
              ? `<tot-outcome work-id="${work.id}" status="${outcome.status}">${outcome.evidence}</tot-outcome>`
              : (work.result ?? ""),
          );
        this.update(work.id, {
          status: nextStatus,
          ...(input.assignmentWorkId
            ? { result: this.work(input.assignmentWorkId)?.result ?? null }
            : {}),
        });
        this.store.set(`run-state:${work.id}`, {
          backend: "tot-provider",
          runId: work.run_id,
          status,
          observedAt: now(),
        });
        this.saveSession({
          ...session,
          state: session.nativeChildGate
            ? "unverified"
            : this.pending().some((r) => r.sessionId === sessionId)
              ? "waiting"
              : "idle",
          activeInputId: null,
          activeTurnId: null,
        });
      });
      queueMicrotask(() => this.recover());
    }
  }
  projectMessage(
    session: NativeProviderSession,
    input: InputReceipt,
    itemId: string,
    text: string,
    complete: boolean,
    phase: string | null = null,
  ) {
    if (phase != null && !["commentary", "partial_answer", "final_answer"].includes(phase)) return;
    if (typeof text !== "string" || text.length > 500000)
      throw new Error("Invalid provider message.");
    const work = this.work(input.assignmentWorkId ?? input.workId),
      clean = factEnvelope(text).text;
    const id = `provider-message:${session.id}:${itemId}`,
      previous = this.store.all("messages", "id=?", id)[0];
    const streamingKey = hash([session.id, input.nativeTurnId, itemId, "", false]),
      eventKey = complete
        ? hash([session.id, input.nativeTurnId, itemId, clean, true])
        : streamingKey;
    this.store.transaction(() => {
      // One in-progress row, replaced as the reply grows. Do not keep every prefix.
      this.store.statement("DELETE FROM coordinator_events WHERE event_key=?").run(streamingKey);
      this.event(
        session,
        input,
        "assistant",
        { messageId: id, itemId, phase, textLength: clean.length, complete },
        eventKey,
      );
      this.store.put("messages", {
        id,
        project_id: work.project_id,
        role: "assistant",
        text: clean,
        work_id: work.id,
        created_at: previous?.created_at ?? now(),
      });
      if (complete) {
        // The completed item carries the full text, so the streaming buffer is no longer needed.
        const textKey = `provider-text:${session.id}:${itemId}`;
        if (this.store.statement("DELETE FROM settings WHERE key=?").run(textKey).changes)
          this.store.changed("settings", textKey);
      }
      this.store.set(`message-source:${id}`, {
        backend: "tot-provider",
        sessionId: session.id,
        itemId,
        runId: work.run_id,
        streaming: !complete,
        phase,
      });
      rememberMedia(this.store, id, clean);
      if (complete) acknowledgeTaskReports(this.store, id);
      if (complete) {
        applyMemoryCandidates(this.store, work, text, itemId);
        this.update(work.id, { result: clean });
      }
    });
  }
  async reconcile(sessionId: string) {
    const session = this.session(sessionId);
    if (!session?.nativeThreadId || this.dispatches.has(sessionId)) return;
    if (!session.activeInputId) {
      if (
        session.activeTurnId ||
        session.nativeChildGate ||
        session.creationUncertain ||
        session.state === "retired" ||
        this.pending().some((request) => request.sessionId === sessionId)
      )
        throw new Error(
          "Finish or reconcile the active provider turn and pending decisions before refreshing its instructions.",
        );
      await this.ensureSession(session);
      return;
    }
    const client = await this.transport(session);
    const data = await client.request("thread/read", {
      threadId: session.nativeThreadId,
      includeTurns: true,
    });
    const input = this.store.get(`provider-input:${session.activeInputId}`);
    if (!input) throw new Error("The accepted provider input is unavailable.");
    const turn = data.thread?.turns?.find((turn) => turn.id === input.nativeTurnId);
    if (!turn || !input.nativeTurnId) {
      this.saveSession({ ...session, state: "unverified" });
      return;
    }
    for (const item of turn.items ?? [])
      if (item.type === "agentMessage")
        this.projectMessage(
          session,
          input,
          item.id,
          item.text,
          turn.status !== "inProgress",
          item.phase,
        );
    if (turn.status !== "inProgress")
      this.notification(sessionId, {
        method: "turn/completed",
        params: { threadId: session.nativeThreadId, turn },
      });
  }
  source({ workId, coordinatorRunId, sourceWorkId = workId }: CoordinatorBinding) {
    const target = this.work(workId),
      source = this.work(sourceWorkId),
      binding = this.store.get(`work-source:${sourceWorkId}`);
    const assertCurrent = () => {
      const session = this.session(binding?.sessionId),
        current = this.store.get(`work-source:${sourceWorkId}`),
        currentWork = this.work(sourceWorkId);
      if (
        !target ||
        !source ||
        !session ||
        binding?.backend !== "tot-provider" ||
        hash(current) !== hash(binding) ||
        !this.active() ||
        this.store.get("provider-current-session") !== session?.id ||
        session.epoch !== binding.epoch ||
        session.activeTurnId !== binding.nativeTurnId ||
        currentWork.run_id !== coordinatorRunId ||
        binding.runId !== coordinatorRunId ||
        session.state !== "running" ||
        !this.clients.has(session.id) ||
        this.store.get(`stop:${workId}`) ||
        this.store.get(`stop:${sourceWorkId}`) ||
        this.store.get(`stopped-run:${coordinatorRunId}`)
      )
        throw new Error("The Tot-provider source is no longer the authorized live session/run.");
      if (workId !== sourceWorkId) {
        const handoff = this.store.get(
          `runtime-handoff:${target.coordinator_id}:${source.coordinator_id}`,
        );
        if (
          ["completed", "cancelled", "interrupted", "rolled_back"].includes(target.status) ||
          handoff?.phase !== "active" ||
          handoff.to?.sessionId !== session.id ||
          !handoff.workIds.includes(target.id)
        )
          throw new Error(
            "This legacy outcome has no acknowledged transfer to this provider source.",
          );
      }
    };
    assertCurrent();
    return {
      target,
      source,
      assertCurrent,
      verify: async () => {
        assertCurrent();
        const session = this.requireSession(binding?.sessionId ?? "");
        return {
          thread: { runtimeMode: session.selection.runtimeMode, interactionMode: "default" },
          provenance: { ...binding, workId: sourceWorkId },
        };
      },
    };
  }
  providerRequest(sessionId: string, client: CodexTransport, value: unknown) {
    const message = codexServerRequest(value);
    if (!message) {
      if (isRecord(value) && (typeof value.id === "string" || typeof value.id === "number"))
        client.reject(value.id);
      return;
    }
    const session = this.requireSession(sessionId),
      input = session.activeInputId
        ? this.store.get(`provider-input:${session.activeInputId}`)
        : null;
    if (
      !input ||
      message.params?.threadId !== session.nativeThreadId ||
      message.params?.turnId !== input.nativeTurnId
    )
      return client.reject(message.id);
    const key = hash([session.id, input.nativeTurnId, message.id]);
    const questions =
      message.method === "item/tool/requestUserInput"
        ? (message.params.questions ?? []).map((q) => ({
            id: q.id,
            header: String(q.header ?? "").slice(0, 120),
            question: String(q.question ?? "").slice(0, 4000),
            options: (q.options ?? []).map((o) => ({
              label: String(o.label).slice(0, 240),
              description: String(o.description ?? "").slice(0, 500),
            })),
            allowCustomAnswer: true,
          }))
        : null;
    this.store.set(`provider-request:${key}`, {
      key,
      sessionId,
      epoch: session.epoch,
      workId: input.workId,
      assignmentWorkId: input.assignmentWorkId,
      turnId: message.params.turnId,
      kind: questions ? "question" : "permission",
      nativeRequestId: message.id,
      questions,
      summary: questions
        ? undefined
        : String(
            ("command" in message.params ? message.params.command : undefined) ??
              ("reason" in message.params ? message.params.reason : undefined) ??
              message.method,
          )
            .replace(/(?:Bearer\s+|(?:token|api[_-]?key|secret)\s*[=:]\s*)[^\s]+/gi, "[redacted]")
            .slice(0, 2000),
      status: "pending",
      createdAt: now(),
    });
    this.store.set(`run-state:${input.workId}`, {
      backend: "tot-provider",
      runId: this.work(input.workId).run_id,
      status: "waiting",
      observedAt: now(),
    });
    this.requests.set(key, { sessionId, client, id: message.id });
    this.saveSession({ ...session, state: "waiting" });
    this.event(
      session,
      input,
      "request",
      { key, kind: questions ? "question" : "permission" },
      key,
    );
    this.notify();
  }
  pending() {
    return this.store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'provider-request:*'")
      .all()
      .map((r) => JSON.parse(String(r.value)) as ProviderRequestRecord)
      .filter((r: { status: string }) => ["pending", "responding"].includes(r.status))
      .map((r) => ({ ...r, live: this.requests.has(r.key) }));
  }
  answer({
    key,
    decision,
    answers,
  }: {
    key: string;
    decision?: string;
    answers?: Record<string, { answers: string[] }>;
  }) {
    const record = this.store.get(`provider-request:${key}`),
      pending = this.requests.get(key),
      session = this.session(record?.sessionId);
    if (
      !record ||
      !pending ||
      !session ||
      session?.activeTurnId !== record.turnId ||
      session.epoch !== record.epoch ||
      this.store.get(`stop:${record.workId}`) ||
      (record.assignmentWorkId && this.store.get(`stop:${record.assignmentWorkId}`))
    )
      throw new Error(
        "This provider request is no longer live. Reconcile it without replaying a decision.",
      );
    const decisionHash = hash({ decision, answers });
    if (record.status === "responding") {
      if (record.decisionHash !== decisionHash)
        throw new Error("A different answer is awaiting provider acknowledgement.");
      return { state: "awaiting-provider-ack" };
    }
    const responding = () =>
      this.store.set(`provider-request:${key}`, {
        ...record,
        decisionHash,
        status: "responding",
        sentAt: now(),
      });
    if (record.kind === "permission") {
      if (!decision || !["decline", "cancel", "accept"].includes(decision))
        throw new Error("Choose an explicit permission decision.");
      responding();
      pending.client.respond(pending.id, { decision });
    } else {
      if (
        !answers ||
        !record.questions ||
        Object.keys(answers).some((id) => !record.questions?.some((q) => q.id === id)) ||
        record.questions.some(
          (q) =>
            !Array.isArray(answers[q.id]?.answers) ||
            answers[q.id].answers.some((a) => typeof a !== "string" || a.length > 24000),
        )
      )
        throw new Error("Answer the exact current questions.");
      responding();
      pending.client.respond(pending.id, { answers });
    }
    this.notify();
    return { state: "awaiting-provider-ack" };
  }
  async steer(id: string, text: string, clientId: string) {
    const work = this.work(id),
      binding = this.store.get(`work-source:${id}`),
      session = this.session(binding?.sessionId);
    if (
      !this.owns(work) ||
      !binding ||
      !session?.nativeThreadId ||
      !session.activeTurnId ||
      session?.state !== "running" ||
      session.activeTurnId !== binding.nativeTurnId ||
      this.store.get(`stop:${id}`)
    )
      throw new Error("There is no live unblocked Tot-provider turn to steer.");
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 10000 ||
      !/^[a-zA-Z0-9-]{16,80}$/.test(clientId ?? "")
    )
      throw new Error("A bounded instruction and stable message ID are required.");
    const key = `provider-guidance:${clientId}` as const,
      previous = this.store.get(key);
    if (previous) {
      if (previous.workId !== id || previous.text !== text.trim())
        throw new Error("This guidance ID belongs to different input.");
      if (previous.phase !== "accepted")
        throw new Error("Guidance acceptance is uncertain. Reconcile before sending again.");
      return previous;
    }
    const client = await this.transport(session);
    this.store.transaction(() => {
      this.store.set(key, {
        workId: id,
        text: text.trim(),
        phase: "dispatching",
        turnId: session.activeTurnId,
      });
      this.store.put("messages", {
        id: clientId,
        project_id: work.project_id,
        role: "user",
        text: text.trim(),
        work_id: binding.assignmentWorkId ?? id,
        created_at: now(),
      });
    });
    try {
      await client.request("turn/steer", {
        threadId: session.nativeThreadId,
        expectedTurnId: session.activeTurnId,
        input: [{ type: "text", text: text.trim() }],
        clientUserMessageId: clientId,
      });
      this.store.set(key, { ...this.store.get(key), phase: "accepted" });
    } catch (error) {
      this.store.set(key, { ...this.store.get(key), phase: "uncertain" });
      throw error;
    } finally {
      this.notify();
    }
    return this.store.get(key);
  }
  async stop(id: string, runId?: string | null): Promise<"interrupted" | "waiting"> {
    const original = this.work(id),
      control = this.controlFor(id);
    if (!this.owns(original) && control) {
      if (runId && runId !== original.run_id && runId !== control.run_id)
        throw new Error("The retained work has moved to another execution.");
      stopOrderedWork(this.store, id);
      this.store.set(`stop:${id}`, { requestedAt: now(), completed: false });
      await this.stop(control.id, control.run_id);
      for (const worker of this.store.get(`workers:${id}`, []))
        if (!terminalRunStatuses.has(worker.status) && worker.runId) {
          // eslint-disable-next-line react-doctor/async-await-in-loop -- each stop confirmation updates the shared worker records before the next run is stopped
          const stopped = await stopRun(this.store, this.worker, worker, true);
          if (stopped.status === "confirmed")
            this.store.set(
              `workers:${id}`,
              this.store
                .get(`workers:${id}`, [])
                .map((w) =>
                  w.threadId === worker.threadId && w.runId === worker.runId
                    ? { ...w, status: stopped.runStatus }
                    : w,
                ),
            );
        }
      const complete =
        this.store.get(`stop:${control.id}`)?.completed &&
        this.store
          .get(`workers:${id}`, [])
          .every((w: { status: string }) => terminalRunStatuses.has(w.status));
      this.store.set(`stop:${id}`, {
        ...this.store.get(`stop:${id}`),
        completed: Boolean(complete),
      });
      if (complete) this.update(id, { status: "interrupted" });
      return complete ? "interrupted" : "waiting";
    }
    const work = this.work(id),
      source = this.store.get(`work-source:${id}`),
      session = this.session(source?.sessionId);
    if (!work || !this.owns(work) || (runId && runId !== work.run_id))
      throw new Error("Choose the exact Tot-provider run to stop.");
    stopOrderedWork(this.store, id);
    this.store.set(`stop:${id}`, { runId: work.run_id, requestedAt: now() });
    if (work.run_id) this.store.set(`stopped-run:${work.run_id}`, true);
    if (
      session?.activeTurnId &&
      session.nativeThreadId &&
      source?.nativeTurnId === session.activeTurnId
    )
      await (
        await this.transport(session)
      ).request("turn/interrupt", {
        threadId: session.nativeThreadId,
        turnId: session.activeTurnId,
      });
    for (const target of this.store.get(`workers:${id}`, []))
      if (!terminalRunStatuses.has(target.status) && target.runId)
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each stop confirmation updates the shared worker records before the next run is stopped
        await stopRun(this.store, this.worker, target, true);
    await this.finishStop(id);
    this.notify();
    return this.store.get(`stop:${id}`)?.completed ? "interrupted" : "waiting";
  }
  async finishStop(id: string): Promise<void> {
    const control = this.controlFor(id),
      source = this.store.get(`work-source:${id}`) ?? this.store.get(`work-source:${control?.id}`),
      session = this.session(source?.sessionId);
    if (control && !this.owns(this.work(id))) await this.finishStop(control.id);
    if (!this.store.get(`stop:${id}`) || this.store.get(`stop:${id}`)?.completed) return;
    let pending =
      Boolean(
        source && session && session.activeTurnId === source.nativeTurnId && session.activeInputId,
      ) || Boolean(control && !this.store.get(`stop:${control.id}`)?.completed);
    for (const target of this.store.get(`workers:${id}`, [])) {
      if (terminalRunStatuses.has(target.status)) continue;
      if (!target.runId) {
        pending = true;
        continue;
      }
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each stop confirmation updates the shared worker records before the next run is stopped
      const result = await stopRun(this.store, this.worker, target, false);
      if (result.status !== "confirmed") pending = true;
      else {
        rememberStoppedAgent(
          this.store,
          {
            ...target,
            status: result.runStatus,
            completedAt: now(),
          },
          "stop",
        );
        this.store.set(
          `workers:${id}`,
          this.store
            .get(`workers:${id}`, [])
            .map((w) =>
              w.runId === target.runId && w.threadId === target.threadId
                ? { ...w, status: result.runStatus }
                : w,
            ),
        );
      }
    }
    if (!pending) {
      this.store.set(`stop:${id}`, { ...this.store.get(`stop:${id}`), completed: true });
      this.update(id, { status: "interrupted" });
    } else
      this.update(id, {
        error: "Stop requested; waiting for exact provider/worker terminal confirmation.",
      });
  }
  view() {
    const session = this.session();
    const config = this.configuration();
    return {
      backend: this.store.get("coordinator-backend", "legacy-t3"),
      config: config
        ? {
            version: config.version,
            profileId: config.profileId,
            source: config.source,
          }
        : null,
      requestedLegacySelection: this.store.get("selection"),
      requestedOptions: selectionOptions(this.store.get("selection")),
      catalog: this.store.get("provider-catalog"),
      selection: this.store.get("provider-selection"),
      session: session
        ? {
            id: session.id,
            epoch: session.epoch,
            state: session.state,
            nativeThreadId: session.nativeThreadId,
            instructionHash: session.instructionHash,
            activeTurnId: session.activeTurnId,
          }
        : null,
      pending: this.pending(),
      policy: { ...providerInstructions(this.store), text: undefined },
      handoff: this.store.get("provider-handoff"),
    };
  }

  async handleMcp(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    body: {
      id?: string | number | null;
      method?: string;
      params?: { protocolVersion?: string; name?: string; arguments?: unknown };
    },
  ) {
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const sessionId = token && [...this.tokens].find(([, digest]) => digest === hash(token))?.[0];
    const reply = (status: number, value?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(value ? JSON.stringify(value) : "");
    };
    if (!sessionId || req.headers.origin)
      return reply(403, { error: "No scoped provider tool connection." });
    if (req.method !== "POST") return reply(405);
    if (body.id == null) return reply(202);
    try {
      let result;
      if (body.method === "initialize")
        result = {
          protocolVersion: body.params?.protocolVersion ?? "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "tot", version },
        };
      else if (body.method === "tools/list") result = { tools };
      else if (body.method === "ping") result = {};
      else if (body.method === "tools/call") {
        if (!tools.some((tool) => tool.name === body.params?.name))
          throw new Error("Unknown Tot tool.");
        if (!body.params?.name) throw new Error("Unknown Tot tool.");
        const value = await this.tool(sessionId, body.params.name, body.params.arguments ?? {});
        const text = JSON.stringify(value ?? null);
        result = {
          content: [
            {
              type: "text",
              text:
                Buffer.byteLength(text) <= 8192
                  ? text
                  : JSON.stringify({
                      truncated: true,
                      reason:
                        "Narrow the context query or request a smaller page. No oversized result was injected.",
                    }),
            },
          ],
        };
      } else throw new Error("Unsupported provider tool operation.");
      reply(200, { jsonrpc: "2.0", id: body.id, result });
    } catch {
      reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: "Tot rejected this operation. Inspect the exact current work, authority, stopped/pending state and saved route receipt before retrying.",
            },
          ],
        },
      });
    }
  }
  close() {
    this.closed = true;
    for (const client of this.clients.values()) client.close();
    this.tokens.clear();
  }
}
