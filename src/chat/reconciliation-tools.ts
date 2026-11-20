export const reconciliationTools = [
  {
    name: "tot_tasks",
    description:
      "List unfinished Tot tasks within your assignment, or look up a completed task by exact title or ID.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200 },
        projectId: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        includeHistory: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tot_lifecycle",
    description:
      "Queue verification for completed worker tasks within the user's original reconciliation request. Tot verifies the original user request from the active assignment. Use stable requestId and workId or workIds. Tot verifies saved handoffs, required checks and worker status before closing each task.",
    inputSchema: {
      type: "object",
      properties: {
        action: { const: "complete" },
        requestId: { type: "string" },
        workId: { type: "string" },
        workIds: { type: "array", maxItems: 20, items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["action", "requestId", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "tot_requests",
    description:
      "Read unresolved intake for the reconciliation request. Address a stale follow-up at its current revision only when you can quote the final reply that delivered it in full.",
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: ["read", "addressed"] },
        workId: { type: "string" },
        revision: { type: "integer", minimum: 0 },
        offset: { type: "integer", minimum: 0 },
        reason: { type: "string" },
        evidence: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

export const reconciliationTool = (name: unknown) =>
  reconciliationTools.some((tool) => tool.name === name);
