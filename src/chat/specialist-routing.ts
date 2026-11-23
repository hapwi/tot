import type { Persona } from "../act-as.ts";
import type { Store } from "../store.ts";
import { projectAuthorized } from "../connections.ts";
import { routingFactText, safeMemoryText } from "../personal-memory.ts";
import {
  addressesTot,
  namesRecipient,
  personaInvocation,
} from "../../web/src/lib/persona-routing.ts";

const compact = (value: string, limit: number) =>
  safeMemoryText(value) && !/(?:https?:\/\/|\S+@\S+|\b\d{3,}[- .]\d{3,})/i.test(value)
    ? value.replace(/\s+/g, " ").trim().slice(0, limit)
    : "";

export function routingCapabilities(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 8 ||
    value.some((label) => typeof label !== "string" || !routingFactText(label))
  )
    throw new Error("Use up to eight short, non-sensitive expertise labels.");
  return [...new Set((value as string[]).map((label) => label.trim()))];
}

type RoutingEntry = {
  id: string;
  name: string;
  role: "Project bot" | "Persona";
  description: string;
  projectId?: string;
  capabilities: string[];
  knowledge: string[];
  knowledgeSource?: "approved project memory";
  source: "project registration" | "persona settings";
  updatedAt: string;
};

/** Derived on demand. Never retain a routing cache across revocations or read private history. */
export function specialistIndex(
  store: Store,
  recipients: readonly Persona[],
  environmentId: string | undefined,
) {
  const now = new Date().toISOString();
  const visible = environmentId
    ? recipients.filter(
        (recipient) =>
          !recipient.projectId || projectAuthorized(store, recipient.projectId, environmentId),
      )
    : recipients.filter((recipient) => !recipient.projectId);
  const scopes = [...new Set(visible.flatMap(({ projectId }) => (projectId ? [projectId] : [])))];
  const facts = scopes.length
    ? store
        .statement(
          `SELECT scope,value,updated_at FROM (
      SELECT scope,value,updated_at,ROW_NUMBER() OVER(PARTITION BY scope ORDER BY updated_at DESC, key) AS position
      FROM memory_facts
      WHERE key GLOB 'routing.*' AND category='project' AND status='current'
        AND json_extract(source, '$.routing')=1
        AND json_extract(source, '$.kind') IN ('user','correction')
        AND scope IN (SELECT value FROM json_each(?))
    ) WHERE position <= 3 ORDER BY updated_at DESC`,
        )
        .all(JSON.stringify(scopes))
    : [];
  return visible.flatMap((recipient): RoutingEntry[] => {
    const name = compact(recipient.name, 60);
    if (!name) return [];
    const notes = facts.filter(
      (row) => row.scope === recipient.projectId && routingFactText(row.value),
    );
    const capabilities = (recipient.capabilities ?? []).filter(routingFactText).slice(0, 8);
    return [
      {
        id: recipient.id,
        name,
        role: recipient.projectBot ? "Project bot" : "Persona",
        description: compact(recipient.description, 180),
        ...(recipient.projectId ? { projectId: recipient.projectId } : {}),
        capabilities,
        knowledge: notes.map((row) => String(row.value)),
        ...(notes.length ? { knowledgeSource: "approved project memory" as const } : {}),
        source: recipient.projectBot ? "project registration" : "persona settings",
        updatedAt: [recipient.updatedAt || now, ...notes.map((row) => String(row.updated_at))]
          .sort()
          .at(-1)!,
      },
    ];
  });
}

const ignored = new Set(
  "could would should help with this that about when and the for need please from what can you want into just use make using work update check change review task project persona like".split(
    " ",
  ),
);
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+-]{2,}/gu) ?? []).filter(
      (word) => !ignored.has(word),
    ),
  );
function matches(query: Set<string>, label: string) {
  return [...words(label)].filter((word) => query.has(word)).length;
}

export function routeSpecialists(
  entries: readonly RoutingEntry[],
  request: string,
  selection: { id?: string; projectId?: string } = {},
) {
  // Approved topics are used to score a route. Keep their wording out of model tool history.
  const candidate = ({ knowledge: _knowledge, knowledgeSource: _source, ...entry }: RoutingEntry) =>
    entry;
  const explicit = (entry: RoutingEntry | undefined) => ({
    status: entry ? ("explicit" as const) : ("fallback" as const),
    recipient: entry ? candidate(entry) : undefined,
    alternatives: [],
  });
  if (selection.id) return explicit(entries.find((entry) => entry.id === selection.id));
  const plain = request.split(/\n\n<tot-act-as>/, 1)[0]!.slice(0, 4000);
  const invocation = personaInvocation(plain, entries);
  if (invocation.type === "invoke")
    return explicit(entries.find((entry) => entry.id === invocation.id));
  if (
    invocation.type === "create" ||
    addressesTot(plain) ||
    entries.some((entry) => namesRecipient(plain, entry.name))
  )
    return explicit(undefined);
  if (selection.projectId)
    return explicit(
      entries.find(
        (entry) => entry.role === "Project bot" && entry.projectId === selection.projectId,
      ),
    );
  const terms = words(plain);
  const ranked = entries
    .map((entry) => ({
      entry,
      score:
        matches(terms, entry.name) * 3 +
        Math.min(matches(terms, entry.description), 3) +
        Math.max(0, ...entry.capabilities.map((label) => matches(terms, label) * 3)) +
        Math.max(0, ...entry.knowledge.map((label) => matches(terms, label) * 3)),
    }))
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
  const first = ranked[0];
  const clear = first && (!ranked[1] || first.score >= ranked[1].score + 3);
  return {
    status: clear ? ("matched" as const) : ("fallback" as const),
    recipient: clear ? candidate(first.entry) : undefined,
    alternatives: (clear ? ranked.slice(1) : ranked).map(({ entry }) => candidate(entry)),
  };
}
