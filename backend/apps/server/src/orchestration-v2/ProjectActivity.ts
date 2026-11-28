import type { OrchestrationV2RpcSchemas } from "@t3tools/contracts";
import * as SqlClient from "effect/sql/SqlClient";

type Activity = typeof OrchestrationV2RpcSchemas.projectActivity;

/** Read native run dates directly, without scraping the latest run or reading any transcript. */
export const readProjectActivity = (
  sql: SqlClient.SqlClient,
  { projectIds, from, before }: Activity["input"]["Type"],
) =>
  sql<Activity["output"]["Type"][number]>`
    WITH scoped AS (
      SELECT t.project_id, t.thread_id, substr(t.title, 1, 180) AS title, r.run_id, r.status,
        r.requested_at, r.completed_at,
        json_extract(r.payload_json, '$.rootNodeId') AS root_node_id,
        coalesce(json_extract(r.payload_json, '$.workStartedAt'),
                 json_extract(r.payload_json, '$.startedAt')) AS started_at
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id
      WHERE t.project_id IN ${sql.in(projectIds)}
        AND t.deleted_at IS NULL
        AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
        AND julianday(r.requested_at) < julianday(${before})
    ), ranked AS (
      SELECT *, count(*) OVER (PARTITION BY project_id) AS count,
        row_number() OVER (PARTITION BY project_id ORDER BY
          min(coalesce(julianday(completed_at), julianday(${before})), julianday(${before})) DESC,
          julianday(requested_at) DESC, run_id DESC) AS rank
      FROM scoped
      WHERE julianday(requested_at) >= julianday(${from})
         OR (julianday(completed_at) >= julianday(${from}) AND
             julianday(completed_at) < julianday(${before}))
         OR (julianday(started_at) < julianday(${before}) AND
             (completed_at IS NULL OR julianday(completed_at) >= julianday(${from})))
    )
    SELECT project_id AS projectId, thread_id AS threadId, title, run_id AS runId, status,
      requested_at AS requestedAt, started_at AS startedAt, completed_at AS completedAt, count,
      CASE WHEN julianday(completed_at) >= julianday(${from})
             AND julianday(completed_at) < julianday(${before}) THEN (
        SELECT substr(trim(json_extract(m.payload_json, '$.text')), 1, 320)
        FROM orchestration_v2_projection_messages m
        WHERE m.run_id = ranked.run_id AND m.thread_id = ranked.thread_id
          AND m.node_id = ranked.root_node_id AND m.role = 'assistant' AND m.streaming = 0
          AND trim(json_extract(m.payload_json, '$.text')) <> ''
        ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1
      ) END AS summary
    FROM ranked WHERE rank <= 6 ORDER BY project_id, rank
  `;
