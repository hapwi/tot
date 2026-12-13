import { OrchestrationV2MainPublicFact, type OrchestrationV2RpcSchemas } from "@t3tools/contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

class MainConversationNotFound extends Data.TaggedError("MainConversationNotFound")<{ message: string }> {}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2MainPublicFact));
const pageSize = 50;
const pageBytes = 1_048_576;
const addressedSuffix = "</tot-act-as>";

export const readMainPublicFacts = (
  sql: SqlClient.SqlClient,
  { threadId, after }: typeof OrchestrationV2RpcSchemas.mainPublicFacts.input.Type,
) =>
  Effect.gen(function* () {
    const [thread] = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
        AND thread_id GLOB 'tot-chat:*'
    `;
    if (thread === undefined) return yield* new MainConversationNotFound({ message: "Main conversation not found." });
    const rows = yield* sql<{ payload_json: string; total: number }>`
      WITH candidates AS MATERIALIZED (
        SELECT message_id, length(CAST(payload_json AS BLOB)) + 1 AS bytes
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND run_id IS NULL AND streaming = 0
          ${after === null ? sql`` : sql`AND message_id > ${after}`}
          AND (role = 'assistant' OR (role = 'user'
            AND json_extract(payload_json, '$.createdBy') = 'user'
            AND json_extract(payload_json, '$.creationSource') = 'server'
            AND (substr(json_extract(payload_json, '$.text'), -${addressedSuffix.length}) = ${addressedSuffix}
              OR json_extract(payload_json, '$.context.totVoice') = 1)))
        ORDER BY message_id LIMIT ${pageSize + 1}
      ), budgeted AS (
        SELECT message_id, ROW_NUMBER() OVER (ORDER BY message_id) AS position,
          SUM(bytes) OVER (ORDER BY message_id) AS bytes, COUNT(*) OVER () AS total
        FROM candidates
      )
      SELECT message.payload_json, budgeted.total
      FROM budgeted CROSS JOIN orchestration_v2_projection_messages message
        ON message.message_id = budgeted.message_id AND message.thread_id = ${threadId}
      WHERE budgeted.position = 1 OR (budgeted.position <= ${pageSize} AND budgeted.bytes <= ${pageBytes})
      ORDER BY budgeted.message_id
    `;
    const messages = yield* Effect.forEach(rows, (row) =>
      decode(row.payload_json).pipe(Effect.map(({ context, ...message }) => {
        const records = message.role === "assistant" && message.creationSource === "server" &&
          message.id.startsWith("act-as-reply:")
          ? context?.records.filter((record) => record.kind === "tot-worker-detail") : undefined;
        if (message.role === "user" && context?.totVoice && message.creationSource === "server")
          return { ...message, context: { version: 1 as const, records: [], totVoice: true as const } };
        return records?.length ? { ...message, context: { version: 1 as const, records } } : message;
      })),
    );
    return { threadId, messages, next: (rows[0]?.total ?? 0) > rows.length ? messages.at(-1)!.id : null };
  }).pipe(sql.withTransaction, NodeSqliteClient.readOnly);
