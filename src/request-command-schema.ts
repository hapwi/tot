/** Request lifecycle and ordering fields for tot_requests. Kept free of imports so the request
 * tool can be defined without loading the command implementations. */
export const REQUEST_LIFECYCLE_ACTIONS = [
  "close-out",
  "supersede",
  "bind-hold",
  "assign-cleanup",
  "authorize-resume",
] as const;
export const THREAD_HOLD_ACTIONS = ["amend", "release-hold"] as const;
export const RESULT_ACTIONS = ["report", "link-pr", "unlink-pr", "read-prs"] as const;

export const string = { type: "string" };
export const record = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** Request-scoped lifecycle and ordering fields carried by tot_requests. */
export const requestCommandProperties = {
  commandId: {
    type: "string",
    description: "A stable ID for this lifecycle or ordering command, so a retry is not repeated.",
  },
  workIds: { type: "array", items: string, minItems: 1, maxItems: 20 },
  successorWorkId: string,
  planItemId: string,
  planVersion: { type: "integer" },
  threadId: string,
  runId: string,
  providerInstanceId: string,
  releaseIds: { type: "array", items: string },
  transfers: {
    type: "array",
    items: record({ workId: string, scope: string }, ["workId", "scope"]),
  },
  gate: { enum: ["continue", "check", "stopped", "deferred", "cancelled"] },
  version: { type: "integer" },
  items: {
    type: "array",
    items: record(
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
};

export const resultTool = {
  name: "tot_result",
  description:
    "Run-bound result evidence and links. report: one concise plain-language update for the current worker result, addressed by its exact threadId and runId (kind review=recommendation, input=question, result=assessed outcome, progress=milestone; summary 1–3 sentences without IDs, status codes or links; requestDescription explains the requested outcome and context). Return each text once unchanged; keep results separate. link-pr/unlink-pr: associate one pull request URL with the request that owns the work (requestId), defaulting to the current request, including PRs Tot opened in its own conversation; read-prs lists links and unassigned PRs. Links grant no merge, shipping or external-action authority; finished turns and acceptance are not delivery.",
  inputSchema: record(
    {
      action: { enum: RESULT_ACTIONS },
      threadId: string,
      runId: string,
      requestId: string,
      url: string,
      kind: { enum: ["review", "input", "result", "progress", "no-change"] },
      status: { enum: ["needs-input", "completed", "blocked", "failed", "local-review", "running"] },
      summary: string,
      requestDescription: string,
    },
    ["action"],
  ),
};
