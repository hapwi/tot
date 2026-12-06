import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_runless_idx
    ON orchestration_v2_projection_messages(thread_id, message_id)
    WHERE run_id IS NULL AND streaming = 0
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_transcript_idx
    ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id)
    WHERE type IN ('user_message', 'assistant_message', 'notification') AND json_valid(payload_json)
      AND (type <> 'notification' OR (
        json_extract(payload_json, '$.outcome') = 'completed'
        AND json_extract(payload_json, '$.source.kind') IN ('delegated_task', 'monitor')
      ))
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_partial_reply_idx
    ON orchestration_v2_projection_turn_items(thread_id)
    WHERE type = 'assistant_message' AND json_valid(payload_json) AND (json_extract(payload_json, '$.streaming') = 1
      OR status IN ('failed', 'interrupted', 'cancelled'))
      AND length(trim(json_extract(payload_json, '$.text'))) > 0
  `;
});
