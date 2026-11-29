import type { OrchestrationV2RpcSchemas } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type HandoffRuns = typeof OrchestrationV2RpcSchemas.handoffRuns;
type HandoffRun = HandoffRuns["output"]["Type"][number];

// Older builds created task rows for steers. The accepted message and task share
// the MCP dispatch key even after the original run's task binding was restored.
function steerMessageId(taskId: string) {
  const prefix = "node:delegated-task:";
  if (!taskId.startsWith(prefix)) return null;
  try {
    const command = decodeURIComponent(taskId.slice(prefix.length));
    return /^command:mcp:[^:]+:thread-send:/.test(command)
      ? command.replace(/^command:/, "message:")
      : null;
  } catch {
    return null;
  }
}

export function readHandoffRuns(sql: SqlClient.SqlClient, input: HandoffRuns["input"]["Type"]) {
  const requested = input.taskIds.map((id) => ({ id, messageId: steerMessageId(id) }));
  return sql<Omit<HandoffRun, "held" | "ownsRun"> & { held: number; ownsRun: number }>`
    WITH candidates AS (
      SELECT s.subagent_id AS taskId, r.run_id AS runId, r.status, r.ordinal,
        coalesce(json_extract(r.payload_json, '$.queueHeld'), 0) AS held,
        CASE WHEN json_extract(r.payload_json, '$.delegatedTaskId') = s.subagent_id THEN 2
             WHEN r.ordinal = 1 AND json_extract(c.payload_json, '$.forkedFrom.nodeId') = s.subagent_id THEN 1
             ELSE 0 END AS ownership
      FROM json_each(${JSON.stringify(requested)}) req
      JOIN orchestration_v2_projection_subagents s ON s.subagent_id = json_extract(req.value, '$.id')
      JOIN orchestration_v2_projection_threads c ON c.thread_id = s.child_thread_id
      LEFT JOIN orchestration_v2_projection_messages m ON m.thread_id = c.thread_id AND
        m.message_id = json_extract(req.value, '$.messageId') AND m.role = 'user'
      JOIN orchestration_v2_projection_runs r ON r.thread_id = c.thread_id
      WHERE s.thread_id = ${input.threadId} AND s.origin = 'app_owned'
        AND json_extract(c.payload_json, '$.lineage.parentThreadId') = s.thread_id
        AND json_extract(c.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        AND (json_extract(r.payload_json, '$.delegatedTaskId') = s.subagent_id OR
          (r.ordinal = 1 AND json_extract(c.payload_json, '$.forkedFrom.nodeId') = s.subagent_id) OR
          r.run_id = m.run_id)
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY taskId ORDER BY ownership DESC, ordinal DESC) AS rank
      FROM candidates
    )
    SELECT taskId, runId, status, held, ownership > 0 AS ownsRun FROM ranked WHERE rank = 1
  `.pipe(Effect.map((rows) => rows.map((row) => ({
    ...row, held: Boolean(row.held), ownsRun: Boolean(row.ownsRun),
  }))));
}
