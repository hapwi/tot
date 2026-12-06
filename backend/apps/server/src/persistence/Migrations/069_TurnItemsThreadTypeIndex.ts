import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Partial index for low-volume control/question/error turn-item lookups so
  // type-filtered reads (such as t3_pending_request and SecretRequests) seek
  // directly instead of scanning every turn item in a long thread, without
  // adding write overhead to high-volume message/tool/reasoning rows.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_control_type_idx
    ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id)
    WHERE type IN (
      'user_input_request',
      'approval_request',
      'secret_request',
      'run_interrupt_request',
      'error',
      'subagent'
    )
  `;
});
