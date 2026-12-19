import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Keep a stable integer key independent of the projection table's implicit rowid.
// Only completed text is indexed. Access, visibility and exact LIKE stay in ThreadSearch.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [support] = yield* sql<{ enabled: number }>`SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled`;
  if (!support?.enabled) return;
  yield* sql`CREATE TABLE tot_search_keys(id INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE)`;
  yield* sql`CREATE VIRTUAL TABLE tot_message_search USING fts5(
    text, tokenize='trigram', content='', contentless_delete=1, detail=none
  )`;
  yield* sql`INSERT INTO tot_search_keys(message_id)
    SELECT message_id FROM orchestration_v2_projection_messages
    WHERE streaming = 0 AND role IN ('user','assistant') AND json_valid(payload_json)`;
  yield* sql`INSERT INTO tot_message_search(rowid, text)
    SELECT keys.id, json_extract(messages.payload_json, '$.text')
    FROM tot_search_keys AS keys JOIN orchestration_v2_projection_messages AS messages USING(message_id)`;
  const remove = `
    DELETE FROM tot_message_search WHERE rowid = (SELECT id FROM tot_search_keys WHERE message_id = old.message_id);
    DELETE FROM tot_search_keys WHERE message_id = old.message_id;`;
  const add = `
    INSERT INTO tot_search_keys(message_id) SELECT new.message_id
      WHERE new.streaming = 0 AND new.role IN ('user','assistant') AND json_valid(new.payload_json);
    INSERT INTO tot_message_search(rowid, text)
      SELECT id, json_extract(new.payload_json, '$.text') FROM tot_search_keys WHERE message_id = new.message_id;`;
  yield* sql.unsafe(`CREATE TRIGGER tot_search_insert AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.streaming = 0 BEGIN ${add} END`);
  yield* sql.unsafe(`CREATE TRIGGER tot_search_delete AFTER DELETE ON orchestration_v2_projection_messages
    WHEN old.streaming = 0 BEGIN ${remove} END`);
  yield* sql.unsafe(`CREATE TRIGGER tot_search_update AFTER UPDATE OF message_id, payload_json, streaming, role
    ON orchestration_v2_projection_messages WHEN old.streaming = 0 OR new.streaming = 0
    BEGIN ${remove} ${add} END`);
});
