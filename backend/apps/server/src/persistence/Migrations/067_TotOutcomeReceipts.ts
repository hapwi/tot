import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_tot_outcome_receipts (
      thread_id TEXT NOT NULL,
      provider_thread_id TEXT NOT NULL,
      native_thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      PRIMARY KEY (thread_id, provider_thread_id, native_thread_id, message_id)
    ) WITHOUT ROWID
  `;
});
