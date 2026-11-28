import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Adapted from T3 Code (MIT), a62bc8156d. Match ProjectionStore's ordering lookup.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_message_ordinal_idx
    ON orchestration_v2_projection_turn_items(
      thread_id, json_extract(payload_json, '$.messageId'), ordinal
    )
    WHERE type IN ('user_message', 'assistant_message') AND json_valid(payload_json)
  `;
});
