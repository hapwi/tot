import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { attachProof, type ProofPost } from "./proof-attachments.ts";
import { HANDOFF_FIELDS } from "./worker-handoff.ts";
import { reportWorker } from "./worker-reporting.ts";
import { actingFor } from "./acting-for.ts";
import { workerForCapability } from "./worker-capability.ts";
import { workerEnvironmentIds } from "./connections.ts";
import type { TaskCheckVerifier } from "./task-checks.ts";
import { isRecord, errorMessage } from "./shared/json.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";
import { appReferenceSchema } from "./shared/app-references.ts";
import type { RoutineScheduler } from "./routines.ts";

const capability = {
  type: "string",
  description: "The capability from your Tot brief. It is bound to this one assignment.",
};
export const workerTools = [
  {
    name: "tot_report",
    description:
      'Send Tot a short typed report for this assignment. kind "progress": useful progress (summary). kind "needs-input": a question only the user can answer (question, optional summary for context); keep working on what you can. kind "handoff-ready", the default, before your final message: summary, changed files, checks, unfinished work and proof ids. You get a durable receipt, and repeating the same report returns the same receipt. A report is only your description: it answers no pending request, grants no approval, lifts no hold or stop, cannot complete the task and authorizes no commit, push, pull request, shipping or other action. Tot confirms completion from T3\'s own run status. ' +
      HANDOFF_FIELDS,
    inputSchema: {
      type: "object",
      properties: {
        capability,
        threadId: {
          type: "string",
          description:
            "Optional own thread ID, if supplied in your brief. Omit it to resolve the accepted worker from your capability.",
        },
        kind: { enum: ["progress", "needs-input", "handoff-ready"] },
        summary: { type: "string", minLength: 1, maxLength: 2000 },
        question: { type: "string" },
        changedFiles: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
          maxItems: 50,
        },
        checks: {
          type: "array",
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              command: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
              result: { enum: ["passed", "failed", "not-run"] },
              note: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
              evidenceItemId: {
                type: "string",
                minLength: 1,
                maxLength: 1000,
                pattern: "^[^\\r\\n]+$",
                description:
                  "Optional exact native command item.id, not a tool-call or output chunk id. Give the exact executed command; Tot recognizes its shell launcher and verifies the exit code independently.",
              },
            },
            required: ["command", "result"],
            additionalProperties: false,
          },
        },
        unfinished: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
          maxItems: 20,
        },
        decisions: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
          maxItems: 8,
        },
        risks: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 300, pattern: "^[^\\r\\n]+$" },
          maxItems: 8,
        },
        proof: {
          type: "array",
          items: { type: "string" },
          maxItems: 8,
          description:
            "Exact posted IDs returned by tot_proof for this task. Use [] if none; never paths, URLs or command IDs.",
        },
      },
      required: ["capability"],
      additionalProperties: false,
    },
  },
  {
    name: "tot_proof",
    description:
      "Share requested deliverables and useful visual evidence from your own checkout as native attachments. Keep routine handoff documents and bookkeeping internal; use tot_report for those details. Text and logs belong here only when requested or necessary to the user's outcome. Supported: PNG, JPEG, WebP, GIF, MP4, WebM, MOV, PDF, text and logs. Give 1 to 4 absolute files inside your checkout. Add prUrl only for a pull request linked to your task. This never grants authority to merge, ship or act externally.",
    inputSchema: {
      type: "object",
      properties: {
        capability,
        threadId: {
          type: "string",
          description:
            "Optional own thread ID, if supplied in your brief. Omit it to resolve the accepted worker from your capability.",
        },
        paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4 },
        caption: { type: "string" },
        prUrl: { type: "string" },
      },
      required: ["capability", "paths"],
      additionalProperties: false,
    },
  },
  {
    name: "tot_routine",
    description:
      "Manage Tot routines (scheduled or event-driven jobs) for this assignment's project, when the user's request asks for it. list/history read this project's routines. create makes a routine for this project (Tot fills projectId). update changes an existing routine's title, prompt, schedule, timeZone or apps; pause, resume and delete act on one. Every change needs evidence: the user's exact words from this assignment that ask for it. Keep clientRequestId stable on retry. Routines owned by Tot, another project or a persona are outside your scope; report them in your handoff for Tot. Scheduling grants no extra authority.",
    inputSchema: {
      type: "object",
      properties: {
        capability,
        threadId: {
          type: "string",
          description:
            "Optional own thread ID, if supplied in your brief. Omit it to resolve the accepted worker from your capability.",
        },
        action: { enum: ["list", "history", "create", "update", "pause", "resume", "delete"] },
        id: { type: "string" },
        clientRequestId: { type: "string" },
        evidence: {
          type: "string",
          description: "The user's exact words from this assignment that ask for this change.",
        },
        title: { type: "string" },
        prompt: { type: "string" },
        timeZone: { type: "string" },
        schedule: { type: "object" },
        apps: { type: "array", items: appReferenceSchema, maxItems: 12 },
      },
      required: ["capability", "action"],
      additionalProperties: false,
    },
  },
];

/**
 * A small MCP endpoint for regular T3 worker threads to call Tot. T3 issues per-thread credentials
 * only for its own MCP server, so a third-party server cannot learn which thread is calling. Tot
 * therefore trusts no caller identity: every call carries the assignment capability from that
 * worker's brief. Tot verifies a supplied thread ID or resolves one unique accepted, live,
 * unstopped worker from its routing receipts for exactly that assignment. There is no shared key. It starts nothing and
 * carries no authority.
 */
export class WorkerGateway {
  checkVerifier?: TaskCheckVerifier;
  /** Tot's routine scheduler, so workers can manage their project's routines on request. */
  routines?: RoutineScheduler;
  store: Store;
  t3: T3;
  directory: string;
  post: () => ProofPost | null;
  constructor(store: Store, t3: T3, directory: string, post: () => ProofPost | null) {
    this.store = store;
    this.t3 = t3;
    this.directory = directory;
    this.post = post;
  }
  local(req: Pick<IncomingMessage, "headers" | "method">) {
    return (
      req.method === "POST" &&
      !req.headers.origin &&
      /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? "")
    );
  }
  /** Runs one tool as exactly the assignment's accepted worker, or refuses. */
  async call(name: string, args: unknown) {
    if (!isRecord(args)) throw new Error("Tool arguments must be an object.");
    const { worker, workId, rowId } = workerForCapability(
      this.store,
      workerEnvironmentIds(this.store),
      args.capability,
      args.threadId,
    );
    if (name === "tot_report") {
      const reported = reportWorker(
        this.store,
        {
          workId,
          rowId,
          environmentId: worker.environmentId!,
          threadId: worker.threadId,
          runId: worker.runId ?? "",
        },
        args,
      );
      if ((args.kind ?? "handoff-ready") === "handoff-ready" && this.checkVerifier) {
        const receipt = this.store.get<import("./worker-handoff.ts").HandoffReceipt>(
          `worker-handoff:${reported.receiptId}`,
        );
        if (receipt && receipt.handoff.checks.some((check) => check.result !== "not-run")) {
          const checked = await this.checkVerifier.verifyHandoff(
            receipt,
            worker.projectId!,
            worker.status,
          );
          workerForCapability(
            this.store,
            workerEnvironmentIds(this.store),
            args.capability,
            args.threadId,
          );
          return {
            ...reported,
            verification: checked.phase,
            runStatus: checked.runStatus,
            checkEvidence: checked.checks,
          };
        }
      }
      return reported;
    }
    if (name === "tot_proof") {
      if (worker.environmentId !== this.t3.connection()?.environmentId)
        throw new Error(
          "File proof from another computer is unavailable here; its paths cannot be read on this host.",
        );
      const post = this.post();
      if (!post) throw new Error("Tot Chat is not available to show proof right now.");
      return attachProof(
        this.store,
        this.t3,
        {
          taskId: workId,
          paths: Array.isArray(args.paths) ? (args.paths as string[]) : [],
          result: { threadId: worker.threadId, runId: worker.runId ?? "" },
          ...(typeof args.caption === "string" ? { caption: args.caption } : {}),
          ...(typeof args.prUrl === "string" ? { prUrl: args.prUrl } : {}),
        },
        post,
        join(this.directory, "proof"),
      );
    }
    if (name === "tot_routine") {
      // The run's accepted dispatch names the request it acts for, so a follow-up's own words
      // authorize within this project without another handoff. A stopped request authorizes nothing.
      const binding = () =>
        worker.runId && worker.environmentId
          ? actingFor(this.store, {
              environmentId: worker.environmentId,
              threadId: worker.threadId,
              runId: worker.runId,
            })
          : null;
      const bound = binding();
      if (bound?.stopped) throw new Error("This run's request was stopped.");
      return this.routine(workId, worker.projectId, args, bound?.originId, () => {
        const current = workerForCapability(
          this.store, workerEnvironmentIds(this.store), args.capability, worker.threadId,
        );
        const currentBinding = binding();
        if (
          current.workId !== workId ||
          current.worker.runId !== worker.runId ||
          currentBinding?.originId !== bound?.originId ||
          currentBinding?.stopped
        )
          throw new Error("This run's scheduling request changed or was stopped.");
      });
    }
    throw new Error("Tot offers only tot_report, tot_proof and tot_routine here.");
  }
  /** Routine access scoped to the assignment's project and authorized by the user's own words. */
  private async routine(
    workId: string,
    projectId: string | null | undefined,
    args: Record<string, unknown>,
    originId: string | undefined,
    assertCurrent: () => void,
  ) {
    const scheduler = this.routines;
    if (!scheduler) throw new Error("Tot routines are unavailable on this host.");
    if (!projectId) throw new Error("This assignment has no project for routines.");
    const owned = scheduler.list().filter((routine) => routine.projectId === projectId && !routine.actAs);
    const action = String(args.action);
    if (action === "list") return { projectId, total: owned.length, routines: owned.slice(0, 20) };
    if (args.id !== undefined && !owned.some((routine) => routine.id === args.id))
      throw new Error(
        "That routine belongs to Tot, a persona or another project. Report it in your handoff for Tot.",
      );
    if (action === "history")
      return {
        history: (args.id ? owned.filter((routine) => routine.id === args.id) : owned)
          .flatMap((routine) => scheduler.history(routine.id))
          .toSorted((a, b) => b.scheduledFor.localeCompare(a.scheduledFor))
          .slice(0, 20),
      };
    if (!["create", "update", "pause", "resume", "delete"].includes(action))
      throw new Error("Choose a supported routine action.");
    if (action !== "create" && !args.id) throw new Error("Choose one of this project's routines.");
    // The user's own words authorize a change; a worker's brief or tool output never does.
    const requests = [
      workId,
      ...(originId ? [originId] : []),
      ...(this.store.get<{ feedbackIds?: string[] }>(`developer-brief:${workId}`)?.feedbackIds ??
        []),
    ]
      .map((id) => this.store.all("work", "id=?", id)[0]?.request)
      .filter((text): text is string => typeof text === "string" && text.length > 0);
    const evidence = typeof args.evidence === "string" ? args.evidence.trim() : "";
    if (!evidence || !requests.some((text) => text.includes(evidence)))
      throw new Error(
        "Routine changes need evidence: the user's exact words from this assignment that ask for the change.",
      );
    // Only routine content changes pass through: a worker never moves a routine to Tot, a persona
    // or another project.
    const allowed = [
      "action",
      "id",
      "clientRequestId",
      "evidence",
      "title",
      "prompt",
      "timeZone",
      "schedule",
      "apps",
    ];
    const extra = Object.keys(args).filter(
      (key) => !["capability", "threadId", ...allowed].includes(key),
    );
    if (extra.length) throw new Error(`Unsupported routine fields: ${extra.join(", ")}.`);
    const input = Object.fromEntries(Object.entries(args).filter(([key]) => allowed.includes(key)));
    const command = { ...input, ...(action === "create" ? { projectId } : {}) };
    const commit = await scheduler.prepareCommand(command, workId);
    assertCurrent();
    return commit();
  }
  /** The same reporting operation over local HTTP, for a worker whose T3 has no Tot MCP server. */
  async report(req: IncomingMessage, res: ServerResponse<IncomingMessage>, body: unknown) {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (!this.local(req))
      return send(403, { error: "Tot's worker reports are local to this machine." });
    try {
      send(200, await this.call("tot_report", body));
    } catch (error) {
      send(422, { error: errorMessage(error) });
    }
  }
  async handle(
    req: IncomingMessage,
    res: ServerResponse<IncomingMessage> & { req: IncomingMessage },
    body: { id?: string | number | null; method?: string; params?: Record<string, unknown> },
  ) {
    const reply = (status: number, value?: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(value ? JSON.stringify(value) : "");
    };
    if (!this.local(req))
      return reply(403, { error: "Tot's worker tools are local to this machine." });
    if (body.id == null) return reply(202);
    const respond = (result: unknown) => reply(200, { jsonrpc: "2.0", id: body.id, result });
    try {
      if (body.method === "initialize" || body.method === "tools/list")
        // A local client reached the gateway; this does not identify its environment or session.
        this.store.set("worker-gateway-seen", { at: new Date().toISOString() });
      if (body.method === "initialize")
        return respond({
          protocolVersion: String(body.params?.protocolVersion ?? "2025-03-26"),
          capabilities: { tools: {} },
          serverInfo: { name: "tot-worker", version: "2" },
        });
      if (body.method === "ping") return respond({});
      if (body.method === "tools/list") return respond({ tools: workerTools });
      if (body.method === "tools/call") {
        try {
          const result = await this.call(String(body.params?.name), body.params?.arguments);
          return respond({
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
          });
        } catch (error) {
          return respond({ isError: true, content: [{ type: "text", text: errorMessage(error) }] });
        }
      }
      return reply(200, {
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: "Unsupported method." },
      });
    } catch (error) {
      return reply(400, { error: errorMessage(error) });
    }
  }
}
