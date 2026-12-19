import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Adapted from T3 Code's ordinal buckets (MIT, backend/LICENSE). Counts refer to
// local activity only. Filtered transcripts and inherited rows have other positions.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE tot_timeline_counts (
    thread_id TEXT NOT NULL, bucket INTEGER NOT NULL, items INTEGER NOT NULL,
    PRIMARY KEY (thread_id, bucket)
  ) WITHOUT ROWID`;
  yield* sql`INSERT INTO tot_timeline_counts
    SELECT thread_id, ordinal >> 10, COUNT(*) FROM orchestration_v2_projection_turn_items
    GROUP BY thread_id, ordinal >> 10`;
  const increment = `
    INSERT INTO tot_timeline_counts VALUES (new.thread_id, new.ordinal >> 10, 1)
    ON CONFLICT(thread_id, bucket) DO UPDATE SET items = items + 1;`;
  const decrement = `
    UPDATE tot_timeline_counts SET items = items - 1
      WHERE thread_id = old.thread_id AND bucket = old.ordinal >> 10;
    DELETE FROM tot_timeline_counts
      WHERE thread_id = old.thread_id AND bucket = old.ordinal >> 10 AND items = 0;`;
  yield* sql.unsafe(`CREATE TRIGGER tot_timeline_insert AFTER INSERT ON orchestration_v2_projection_turn_items
    BEGIN ${increment} END`);
  yield* sql.unsafe(`CREATE TRIGGER tot_timeline_delete AFTER DELETE ON orchestration_v2_projection_turn_items
    BEGIN ${decrement} END`);
  yield* sql.unsafe(`CREATE TRIGGER tot_timeline_move AFTER UPDATE OF thread_id, ordinal
    ON orchestration_v2_projection_turn_items
    WHEN old.thread_id IS NOT new.thread_id OR old.ordinal IS NOT new.ordinal
    BEGIN ${decrement} ${increment} END`);
  yield* sql`CREATE INDEX tot_runs_with_restart_work ON orchestration_v2_projection_runs(thread_id, run_id)
    WHERE json_array_length(payload_json, '$.restartCancelledBackgroundWork') > 0`;
  yield* sql`CREATE INDEX tot_restart_sources ON orchestration_v2_projection_runs(
    thread_id, json_extract(payload_json, '$.restartContinuationOfRunId'))
    WHERE json_extract(payload_json, '$.restartContinuationOfRunId') IS NOT NULL`;
  yield* sql`CREATE INDEX tot_provider_turn_attempt ON orchestration_v2_projection_provider_turns(run_attempt_id)`;
  yield* sql`CREATE INDEX tot_result_source ON orchestration_v2_projection_context_transfers(
    target_thread_id, source_thread_id) WHERE type = 'subagent_result'`;
});
