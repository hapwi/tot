import { validateScope } from "./queue.ts";
import { rememberFact, preserveKnowledge } from "./personal-memory.ts";
import type { Store } from "./store.ts";
import type { KnowledgeRow } from "./shared/records.ts";
import { isRecord } from "./shared/json.ts";
type BriefSource = { reference: string; observedAt: string };
export type KnowledgeDetails = {
  [key: string]: unknown;
  brief?: {
    [key: string]: unknown;
    purpose?: string;
    architecture?: string;
    releaseProcess?: string;
    priorities?: string;
    knownProblems?: string;
    sources?: BriefSource[];
    updatedAt?: string;
  };
  corrections?: Record<string, { fact: string; source?: string; updatedAt?: string }>;
};
type KnowledgeUpdate = { projectId: string } & (
  | {
      action: "brief";
      brief: Partial<
        Record<
          "purpose" | "architecture" | "releaseProcess" | "priorities" | "knownProblems",
          string
        >
      >;
      sources: BriefSource[];
    }
  | { action: "correct"; key: string; fact: string; source?: string; replaces?: string }
);

export function knowledgeDetails(
  row: Pick<KnowledgeRow, "details"> | null | undefined,
): KnowledgeDetails {
  try {
    const value: unknown = JSON.parse(row?.details ?? "{}");
    return isRecord(value) ? (value as KnowledgeDetails) : {};
  } catch {
    return {};
  }
}
function applyKnowledge(store: Store, input: KnowledgeUpdate) {
  validateScope(store, input.projectId);
  const now = new Date().toISOString();
  const row = store.all("knowledge", "project_id=?", input.projectId)[0] ?? {
    project_id: input.projectId,
    text: "",
    details: "{}",
    updated_at: now,
  };
  preserveKnowledge(store, row);
  const details = knowledgeDetails(row);
  if (input.action === "brief") {
    const allowed = ["purpose", "architecture", "releaseProcess", "priorities", "knownProblems"];
    if (
      !input.brief ||
      Object.keys(input.brief).some((key) => !allowed.includes(key)) ||
      Object.values(input.brief).some((value) => typeof value !== "string" || value.length > 3000)
    )
      throw new Error(
        "Use concise purpose, architecture, releaseProcess, priorities and knownProblems fields.",
      );
    if (
      !Array.isArray(input.sources) ||
      !input.sources.length ||
      input.sources.length > 20 ||
      input.sources.some(
        (source: { reference: string; observedAt: string }) =>
          typeof source.reference !== "string" ||
          !source.reference.trim() ||
          source.reference.length > 1000 ||
          !Number.isFinite(Date.parse(source.observedAt)),
      )
    )
      throw new Error("Each brief needs source references and observedAt dates.");
    details.brief = {
      ...details.brief,
      ...input.brief,
      sources: input.sources.map((s) => ({ reference: s.reference, observedAt: s.observedAt })),
      updatedAt: now,
    };
  } else if (input.action === "correct") {
    if (
      typeof input.key !== "string" ||
      !/^[a-z0-9.-]{1,100}$/.test(input.key) ||
      typeof input.fact !== "string" ||
      !input.fact.trim() ||
      input.fact.length > 3000
    )
      throw new Error("A correction needs a stable fact key and a concise replacement fact.");
    rememberFact(store, {
      projectId: input.projectId,
      key: input.key,
      category: "project",
      value: input.fact,
      source: {
        kind: "correction",
        reference: input.source?.slice(0, 1000) || "Explicit user correction",
      },
    });
    const corrections = details.corrections ?? {};
    const previous = corrections[input.key];
    const replace = input.replaces ?? previous?.fact;
    if (replace) {
      if (typeof replace !== "string" || replace.length > 6000)
        throw new Error("Use the exact superseded fact.");
      const superseded = replace.trim();
      // A multi-line passage is specific enough to remove verbatim. A single fact removes
      // only whole lines, with or without a list marker, so a short word cannot cut other notes.
      const bare = (line: string) => line.trim().replace(/^[-*•]\s+/, "");
      if (superseded.includes("\n")) row.text = row.text.replaceAll(superseded, "");
      else if (superseded)
        row.text = row.text
          .split("\n")
          .filter((line) => bare(line) !== bare(superseded))
          .join("\n");
    }
    corrections[input.key] = {
      fact: input.fact.trim(),
      source: input.source?.slice(0, 1000) || "Explicit user correction",
      updatedAt: now,
    };
    if (Object.keys(corrections).length > 100)
      throw new Error("This scope has too many correction keys.");
    details.corrections = corrections;
  } else throw new Error("Choose brief or correct.");
  store.put("knowledge", { ...row, updated_at: now, details: JSON.stringify(details) });
  return {
    projectId: input.projectId,
    text: row.text,
    ...details,
    updatedAt: now,
    freshness: "stored knowledge; not a live check",
  };
}

export function updateKnowledge(store: Store, input: KnowledgeUpdate) {
  return store.transaction(() => applyKnowledge(store, input));
}

export function contextKnowledgeDetails(row: Pick<KnowledgeRow, "details"> | null | undefined) {
  const details = knowledgeDetails(row);
  return {
    brief: Object.fromEntries(
      Object.entries(details.brief ?? {}).flatMap(([key, value]) =>
        ["purpose", "architecture", "releaseProcess", "priorities", "knownProblems"].includes(
          key,
        ) && typeof value === "string"
          ? [[key, value.slice(0, 500)]]
          : [],
      ),
    ),
    corrections: Object.fromEntries(
      Object.entries(details.corrections ?? {})
        .slice(-8)
        .map(([key, value]) => [
          key,
          {
            fact: value.fact?.slice(0, 500),
            source: value.source?.slice(0, 200),
            updatedAt: value.updatedAt,
          },
        ]),
    ),
  };
}
