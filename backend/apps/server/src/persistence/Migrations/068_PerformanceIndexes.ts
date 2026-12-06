import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_executed_idx
    ON orchestration_v2_projection_runs(
      thread_id,
      (completed_at IS NULL) DESC,
      completed_at DESC,
      ordinal DESC,
      run_id DESC
    )
    WHERE status <> 'queued'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_thread_status_ordinal_idx
    ON orchestration_v2_projection_runs(thread_id, status, ordinal DESC)
  `;
});
