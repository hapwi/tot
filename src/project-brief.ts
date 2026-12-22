import { goalView } from "./goal-progress.ts";
import { memoryScopes, safeMemoryText } from "./personal-memory.ts";
import { isRecord } from "./shared/json.ts";
import type { Store } from "./store.ts";

const done = new Set(["done", "shipped", "stopped"]);
const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/**
 * A project's living brief: where it's heading, what's decided, what's open, what recently
 * finished and what came out of it. Everything is read from what Tot already recorded; reading
 * it never starts work.
 */
export function projectBrief(store: Store, projectId: string | null) {
  if (!projectId) throw Object.assign(new Error("Choose a project."), { status: 400 });
  memoryScopes(store, projectId);
  const title = store.get("discovery")?.projects?.find((project) => project.id === projectId)?.title ?? projectId;

  const facts = (
    store.db
      .prepare(
        `SELECT key,category,value,status,source,updated_at FROM memory_facts
         WHERE scope=? AND status IN ('current','open') AND category IN ('project','decision','commitment') ORDER BY corrected DESC, updated_at DESC LIMIT 60`,
      )
      .all(projectId) as { key: string; category: string; value: string; status: string; source: string; updated_at: string }[]
  ).filter((row) => safeMemoryText(row.value));
  const fact = (row: (typeof facts)[number]) => {
    let fromUser = false;
    try {
      const source: unknown = JSON.parse(row.source);
      fromUser = isRecord(source) && (source.kind === "user" || source.kind === "correction");
    } catch {}
    return { key: row.key, value: row.value, updatedAt: row.updated_at, fromUser };
  };

  const notes = (
    store.db
      .prepare(
        `SELECT id,kind,text,created_at FROM memory_journal WHERE scope=? AND kind IN ('result','unfinished','observation')
         ORDER BY created_at DESC LIMIT 30`,
      )
      .all(projectId) as { id: string; kind: string; text: string; created_at: string }[]
  ).filter((row) => safeMemoryText(row.text));

  const works = store.all("work", "project_id=? ORDER BY created_at DESC LIMIT 80", projectId);
  const goals = works.values()
    .map((work) => goalView(store, work))
    .filter((goal): goal is NonNullable<typeof goal> => Boolean(goal) && !done.has(goal!.stage))
    .take(6)
    .map((goal) => ({ title: goal.title, stage: goal.stage, next: (goal.next ?? []).slice(0, 3) }))
    .toArray();

  const commitments = facts.filter((row) => row.category === "commitment" && row.status === "open").map(fact);
  const suggestions = [
    ...goals.flatMap((goal) => goal.next),
    ...notes.filter((note) => note.kind === "unfinished").slice(0, 4).map((note) => note.text),
    ...commitments.map((row) => row.value),
  ]
    .map((text) => text.trim())
    .filter((text, index, all) => text && all.indexOf(text) === index)
    .slice(0, 6);

  const outputs = works
    .flatMap((work) =>
      store.get(`artifacts:${work.id}`, []).map((artifact) => ({
        id: artifact.id,
        title: artifact.title,
        createdAt: artifact.createdAt ?? work.updated_at,
      })),
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 12);

  return {
    projectId,
    title,
    direction: facts.filter((row) => row.category === "project" || row.category === "decision").map(fact),
    commitments,
    goals,
    suggestions,
    recent: notes.slice(0, 10).map((note) => ({ id: note.id, kind: note.kind, text: note.text, at: note.created_at })),
    outputs,
    usage: projectUsage(store, projectId, works),
  };
}

/** Observed tokens for this project's worker threads. Threads Tot can't attribute are left out. */
function projectUsage(store: Store, projectId: string, works: { id: string }[]) {
  const threads = new Set<string>();
  for (const work of works)
    for (const worker of store.get(`workers:${work.id}`, []))
      if (worker.threadId && (!worker.projectId || worker.projectId === projectId)) threads.add(worker.threadId);
  const totals = { last7Days: { turns: 0, inputTokens: 0, outputTokens: 0 }, allTime: { turns: 0, inputTokens: 0, outputTokens: 0 } };
  if (!threads.size) return { ...totals, threads: 0 };
  const week = Date.now() - 7 * 24 * 3600e3;
  for (const row of store.db.prepare("SELECT value FROM settings WHERE key GLOB 'run-usage:*'").all()) {
    let usage: unknown;
    try {
      usage = JSON.parse(String(row.value));
    } catch {
      continue;
    }
    if (!isRecord(usage) || !threads.has(String(usage.threadId))) continue;
    const spans = [totals.allTime];
    if (typeof usage.recordedAt === "string" && Date.parse(usage.recordedAt) >= week) spans.push(totals.last7Days);
    for (const span of spans) {
      span.turns++;
      span.inputTokens += count(usage.inputTokens);
      span.outputTokens += count(usage.outputTokens);
    }
  }
  return { ...totals, threads: threads.size };
}
