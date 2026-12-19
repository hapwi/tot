import {
  correctFact,
  forgetFromSettings,
  memoryScopes,
  safeMemoryText,
} from "./personal-memory.ts";
import { isRecord } from "./shared/json.ts";
import type { Store } from "./store.ts";

type Entry = {
  id: string;
  scope: string;
  key: string;
  category: string;
  value: string;
  status: string;
  source: string;
  date: string;
  currentValue: string | null;
  currentSource: string | null;
};
const fields =
  "f.key AS id,f.scope,f.key,f.category,f.value,f.status,f.source,f.updated_at AS date,NULL AS currentValue,NULL AS currentSource";
const current = "f.status IN ('current','open')";
const factQuery = (condition: string) => `SELECT ${fields} FROM memory_facts f WHERE ${condition}`;
const needsConfirmation = `${current} AND f.category IN ('project','decision','commitment')
  AND f.updated_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')`;
const views = {
  current: factQuery(current),
  review: `SELECT p.id,p.scope,p.key,f.category,p.value,'proposal' AS status,p.source,p.created_at AS date,
      f.value AS currentValue,f.source AS currentSource FROM memory_proposals p
      JOIN memory_facts f USING(scope,key) WHERE p.dismissed=0 AND p.previous_value=f.value AND ${current}
    UNION ALL ${factQuery(needsConfirmation)}`,
  history: `${factQuery("f.status NOT IN ('current','open')")}
    UNION ALL SELECT CAST(r.id AS TEXT),r.scope,r.key,r.category,r.value,'previous',r.source,r.recorded_at,NULL,NULL
      FROM memory_revisions r JOIN memory_facts f USING(scope,key) WHERE r.recorded_at >= f.created_at
    UNION ALL SELECT j.id,j.scope,'',j.kind,j.text,'note',j.source,j.created_at,NULL,NULL FROM memory_journal j
      WHERE j.kind NOT IN ('profile','preference','decision','commitment','project')`,
};

function evidence(json: string | null) {
  if (!json || !safeMemoryText(json)) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (isRecord(parsed))
      return {
        kind: String(parsed.kind),
        reference: String(parsed.reference),
        quote: typeof parsed.quote === "string" ? parsed.quote : null,
        recordedAt: typeof parsed.recordedAt === "string" ? parsed.recordedAt : null,
        confirmedAt: typeof parsed.confirmedAt === "string" ? parsed.confirmedAt : null,
      };
  } catch {}
  return null;
}

export function memoryPage(store: Store, params: URLSearchParams) {
  const view = params.get("view");
  if (view !== "current" && view !== "review" && view !== "history")
    throw new Error("Unknown memory view.");
  const project = params.get("scope");
  const allowed = memoryScopes(store, project || undefined);
  const scopes = project ? [project] : allowed;
  const query = (params.get("q") ?? "").trim().toLowerCase().slice(0, 200);
  const pageSize = 24;
  const requested = Math.max(0, Math.floor(Number(params.get("page")) || 0));
  // Apply visibility before counting and paging so redacted rows never leave holes or inflate totals.
  const filtered = `FROM (${views[view]}) WHERE scope IN (${scopes.map(() => "?").join(",")})
    ${query ? "AND (instr(lower(value),?) OR instr(lower(key),?) OR instr(lower(currentValue),?))" : ""}
    AND safe_memory_text(value) AND safe_memory_text(coalesce(currentValue,''))`;
  const bindings = [...scopes, ...(query ? [query, query, query] : [])];
  const total = Number(store.statement(`SELECT count(*) AS n ${filtered}`).get(...bindings)!.n);
  const page = Math.min(requested, Math.max(0, Math.ceil(total / pageSize) - 1));
  const rows = store
    .statement(`SELECT * ${filtered} ORDER BY date DESC, scope, status, id LIMIT ? OFFSET ?`)
    .all(...bindings, pageSize, page * pageSize) as unknown as Entry[];
  const projects = store.get("discovery")?.projects ?? [];
  return {
    scopes: [
      { id: "__workspace__", title: "You" },
      ...projects.map(({ id, title }) => ({ id, title: title || id })),
    ],
    page,
    pageSize,
    total,
    more: (page + 1) * pageSize < total,
    entries: rows.map((row) => ({
      ...row,
      source: evidence(row.source),
      currentSource: evidence(row.currentSource),
    })),
  };
}

export function changeMemory(store: Store, input: unknown) {
  if (!isRecord(input) || typeof input.projectId !== "string" || typeof input.key !== "string")
    throw new Error("Choose a memory to change.");
  const { projectId, key, action } = input;
  memoryScopes(store, projectId);
  return store.transaction(() => {
    const fact = store
      .statement("SELECT * FROM memory_facts WHERE scope=? AND key=?")
      .get(projectId, key);
    if (!fact) throw new Error("This memory has been removed.");
    if (action === "accept" || action === "dismiss") {
      if (typeof input.id !== "string") throw new Error("Choose a suggestion.");
      const proposal = store
        .statement(
          "SELECT * FROM memory_proposals WHERE scope=? AND key=? AND id=? AND dismissed=0",
        )
        .get(projectId, key, input.id);
      if (
        !proposal ||
        proposal.previous_value !== fact.value ||
        !["open", "current"].includes(String(fact.status))
      )
        throw new Error("This suggestion has changed. Refresh Memory.");
      if (action === "dismiss") {
        store.statement("UPDATE memory_proposals SET dismissed=1 WHERE id=?").run(input.id);
      } else {
        correctFact(store, { projectId, key, value: proposal.value });
        const source = JSON.parse(String(proposal.source));
        store
          .statement("UPDATE memory_facts SET source=? WHERE scope=? AND key=?")
          .run(
            JSON.stringify({ ...source, confirmedAt: new Date().toISOString() }),
            projectId,
            key,
          );
      }
      return { saved: true };
    }
    if (
      input.date !== fact.updated_at ||
      input.status !== fact.status ||
      input.previousValue !== fact.value
    )
      throw new Error("This memory has changed. Refresh Memory.");
    if (action === "forget") return forgetFromSettings(store, { projectId, key });
    if (action === "edit") return correctFact(store, { projectId, key, value: input.value });
    const at = new Date().toISOString();
    if (action === "confirm") {
      store
        .statement(
          "UPDATE memory_facts SET source=json_set(source,'$.confirmedAt',?),corrected=1,updated_at=? WHERE scope=? AND key=?",
        )
        .run(at, at, projectId, key);
    } else if (action === "archive" || action === "complete" || action === "restore") {
      if (action === "complete" && (fact.category !== "commitment" || fact.status !== "open"))
        throw new Error("Choose an open commitment.");
      const status =
        action === "archive"
          ? "archived"
          : action === "complete"
            ? "completed"
            : fact.category === "commitment"
              ? "open"
              : "current";
      store
        .statement(
          "UPDATE memory_facts SET status=?,source=json_set(source,'$.recordedAt',COALESCE(json_extract(source,'$.recordedAt'),updated_at)),corrected=1,updated_at=? WHERE scope=? AND key=?",
        )
        .run(status, at, projectId, key);
      if (action === "restore" && fact.category === "commitment")
        store
          .statement(
            "UPDATE memory_facts SET source=json_remove(source,'$.workId') WHERE scope=? AND key=?",
          )
          .run(projectId, key);
    } else throw new Error("Unknown memory action.");
    return { saved: true };
  });
}
