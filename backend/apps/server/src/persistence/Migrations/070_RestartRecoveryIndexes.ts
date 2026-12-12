import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Runtime recovery also needs pending items outside the background-tool types.
  // Keep its lookups proportional to unfinished work, even for long-lived threads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_unfinished_idx
    ON orchestration_v2_projection_turn_items(thread_id, run_id)
    WHERE status IN ('pending', 'running', 'waiting')
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_streaming_idx
    ON orchestration_v2_projection_messages(thread_id, run_id)
    WHERE streaming = 1
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_nodes_unfinished_idx
    ON orchestration_v2_projection_nodes(thread_id, run_id)
    WHERE status IN ('pending', 'starting', 'running', 'waiting')
  `;
});
