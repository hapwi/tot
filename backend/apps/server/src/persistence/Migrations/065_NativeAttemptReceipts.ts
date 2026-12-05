import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_native_attempt_receipts (
      thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      source TEXT NOT NULL,
      action TEXT NOT NULL,
      tool TEXT,
      observed_at TEXT NOT NULL,
      exit_code INTEGER,
      PRIMARY KEY (thread_id, run_id, item_id)
    ) WITHOUT ROWID
  `;
});
