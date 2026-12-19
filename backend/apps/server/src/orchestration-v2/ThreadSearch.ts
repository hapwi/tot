import {
  IsoDateTime,
  OrchestrationThreadSearchSource,
  type OrchestrationSearchThreadsInput,
  type OrchestrationSearchThreadsResult,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

export class ThreadSearchError extends Schema.TaggedError<ThreadSearchError>()(
  "ThreadSearchError",
  {
    operation: Schema.Literals(["query", "decode"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread search ${this.operation} failed.`;
  }
}

const SearchRequest = Schema.Struct({
  pattern: Schema.String,
  trigram: Schema.NullOr(Schema.String),
  prefilterJson: Schema.Boolean,
  limit: Schema.Int,
});
const SearchRow = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  source: OrchestrationThreadSearchSource,
  matchText: Schema.String,
  messageCreatedAt: Schema.NullOr(IsoDateTime),
});

// Plain printable ASCII without quotes or backslashes appears verbatim in JSON strings,
// so a cheap raw LIKE prefilter avoids invoking SQLite's JSON parser on non-matching rows.
const PLAIN_JSON_ASCII = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

function escapeLikePattern(value: string): string {
  return value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_");
}

function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  return offset > 0 && /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(offset - 1, offset + 1));
}

function buildSearchSnippet(text: string, query: string): string {
  const normalizedText = text.replace(/\s+/g, " ").trim();
  if (normalizedText.length <= 240) {
    return normalizedText;
  }
  const normalizedQuery = foldAsciiCase(query.replace(/\s+/g, " ").trim());
  const matchIndex = foldAsciiCase(normalizedText).indexOf(normalizedQuery);
  const bodyLength = 236;
  const contextBefore = Math.max(0, Math.min(72, bodyLength - normalizedQuery.length));
  const idealStart = Math.max(0, matchIndex - contextBefore);
  const bodyStart = Math.min(idealStart, normalizedText.length - bodyLength);
  const bodyEnd = bodyStart + bodyLength;
  const start = splitsSurrogatePair(normalizedText, bodyStart) ? bodyStart - 1 : bodyStart;
  const end = splitsSurrogatePair(normalizedText, bodyEnd) ? bodyEnd + 1 : bodyEnd;
  return `${start > 0 ? "…" : ""}${normalizedText.slice(start, end)}${
    end < normalizedText.length ? "…" : ""
  }`;
}

export class ThreadSearch extends Context.Service<
  ThreadSearch,
  {
    readonly search: (
      input: OrchestrationSearchThreadsInput,
    ) => Effect.Effect<OrchestrationSearchThreadsResult, ThreadSearchError>;
  }
>()("t3/orchestration-v2/ThreadSearch") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const indexed = (yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'tot_message_search'`).length > 0;
  const searchRows = SqlSchema.findAll({
    Request: SearchRequest,
    Result: SearchRow,
    execute: ({ pattern, trigram, prefilterJson, limit }) => sql`
      WITH candidate AS (
        SELECT
          threads.thread_id,
          threads.project_id,
          messages.role,
          messages.created_at AS message_created_at,
          messages.message_id,
          threads.updated_at AS thread_updated_at
        FROM orchestration_v2_projection_messages AS messages
        INNER JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = messages.thread_id
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE threads.deleted_at IS NULL
          AND threads.archived_at IS NULL
          AND threads.thread_id NOT GLOB 'tot-group:*'
          AND projects.deleted_at IS NULL
          AND messages.streaming = 0
          ${trigram === null ? sql`` : sql`AND messages.message_id IN (
            SELECT keys.message_id FROM tot_message_search AS hits
            JOIN tot_search_keys AS keys ON keys.id = hits.rowid
            WHERE tot_message_search MATCH ${trigram}
          )`}
          AND messages.role IN ('user', 'assistant')
          ${prefilterJson ? sql`AND messages.payload_json LIKE ${pattern} ESCAPE '!'` : sql``}
          AND json_extract(messages.payload_json, '$.text') LIKE ${pattern} ESCAPE '!'
      ),
      ranked AS (
        SELECT
          thread_id,
          project_id,
          role AS source,
          message_id,
          message_created_at,
          CASE role WHEN 'user' THEN 0 ELSE 1 END AS match_rank,
          thread_updated_at,
          ROW_NUMBER() OVER (
            PARTITION BY thread_id
            ORDER BY
              CASE role WHEN 'user' THEN 0 ELSE 1 END ASC,
              message_created_at DESC,
              message_id ASC
          ) AS thread_match_rank
        FROM candidate
      ),
      winners AS (
        SELECT thread_id, project_id, source, message_id, message_created_at, match_rank, thread_updated_at
        FROM ranked
        WHERE thread_match_rank = 1
        ORDER BY match_rank ASC, thread_updated_at DESC, thread_id ASC
        LIMIT ${limit}
      )
      SELECT
        winners.thread_id AS "threadId",
        winners.project_id AS "projectId",
        winners.source,
        json_extract(messages.payload_json, '$.text') AS "matchText",
        winners.message_created_at AS "messageCreatedAt"
      FROM winners
      JOIN orchestration_v2_projection_messages AS messages ON messages.message_id = winners.message_id
      ORDER BY winners.match_rank ASC, winners.thread_updated_at DESC, winners.thread_id ASC
    `,
  });

  const search: ThreadSearch["Service"]["search"] = Effect.fn("ThreadSearch.search")(
    function* (input) {
      // A quoted literal trigram only narrows candidates. Keep LIKE authoritative
      // for escaping, short terms, Unicode and SQLite builds without FTS5.
      const token = indexed
        ? input.query.match(/[A-Za-z0-9]{3}/g)?.slice(0, 6).map(part => `"${part}"`).join(" AND ")
        : undefined;
      const rows = yield* sql
        .withTransaction(
          searchRows({
            pattern: `%${escapeLikePattern(input.query)}%`,
            trigram: token ?? null,
            prefilterJson: !token && PLAIN_JSON_ASCII.test(input.query),
            limit: input.limit ?? 50,
          }),
        )
        .pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError(
            (cause) =>
              new ThreadSearchError({
                operation: Schema.isSchemaError(cause) ? "decode" : "query",
                cause,
              }),
          ),
        );
      return {
        matches: rows.map((row) => ({
          threadId: row.threadId,
          projectId: row.projectId,
          source: row.source,
          snippet: buildSearchSnippet(row.matchText, input.query),
          messageCreatedAt: row.messageCreatedAt,
        })),
      };
    },
  );

  return ThreadSearch.of({ search });
});

export const layer = Layer.effect(ThreadSearch, make);
