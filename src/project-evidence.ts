import { safeMemoryText } from "./personal-memory.ts";
import { isRecord } from "./shared/json.ts";
import type { McpTool } from "./shared/worker-mcp.ts";
import type { Store } from "./store.ts";

export type FeatureEvidence = {
  key: string;
  title: string;
  entry: string;
  transitions: string[];
  source: string;
  updatedAt: string;
};
type CorrectionAssessment =
  | { kind: "candidate" }
  | { kind: "judgment"; reason: string }
  | { kind: "check"; source: string; expectation: string };
type CorrectionEvidence = {
  key: string;
  feature: string;
  lesson: string;
  occurrences: string[];
  assessment: CorrectionAssessment;
  updatedAt: string;
};
export type ProjectEvidence = { features: FeatureEvidence[]; corrections: CorrectionEvidence[] };
export type CorrectionInput = { id: string; text: string };

const actions = ["recall", "map-feature", "record-correction", "assess-correction"] as const;
const text = (maxLength: number) => ({ type: "string", maxLength });
export const projectEvidenceTool: McpTool = {
  name: "tot_project_evidence",
  description:
    "Project-scoped feature and verification notes. Recall with a feature name or key on substantive changes. Map a feature from inspected source with its user entry, meaningful state transitions, and repository source/driver path. Record a concrete user correction once using its exact current words and a stable issue key; reuse that key on recurrence. Do not count reminders, retries or status checks as new corrections. On recurrence, distinguish a local constraint from a durable user standard. Save the latter with tot_project_memory and exact supporting words only if it applies across projects. Assess a correction as check only when a repository check exists, or judgment with a reason. Notes are not live proof or permission. Avoid secrets and private transcripts.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: actions },
      projectId: text(200),
      query: text(500),
      key: text(80),
      title: text(100),
      entry: text(240),
      transitions: { type: "array", minItems: 1, maxItems: 5, items: text(200) },
      source: text(240),
      feature: text(80),
      lesson: text(300),
      evidence: text(1000),
      assessment: { enum: ["candidate", "judgment", "check"] },
      expectation: text(300),
      reason: text(300),
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export const projectEvidencePractice =
  "A saved correction, even a recurring one, does not require a new test. Reuse a relevant check if one exists. For a recurring failure with meaningful impact, prefer removing the failure structurally or adding a focused behavior check when it fills a real gap. Keep subjective feedback as judgment. Fix recoverable failures on the same authorized assignment without lifting stops or holds.";

const slot = (projectId: string) => `project-evidence:${projectId}` as const;
const available = (store: Store, projectId: string) =>
  projectId !== "__workspace__" && store.get("discovery")?.projects.some((p) => p.id === projectId);
const clean = (value: unknown, max: number): value is string =>
  // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
  safeMemoryText(value) && value.length <= max && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const keyPattern = /^[a-z0-9][a-z0-9.-]{0,79}$/;
function field(value: unknown, max: number, label: string) {
  if (!clean(value, max)) throw new Error(`Choose a concise, non-secret ${label}.`);
  return value.trim();
}
function key(value: unknown) {
  const checked = field(value, 80, "key");
  if (!keyPattern.test(checked)) throw new Error("Use a stable lowercase dotted key.");
  return checked;
}
function path(value: unknown) {
  const checked = field(value, 240, "repository source or check path");
  if (
    !/^[\w.@/-]+(?:#L\d+)?$/.test(checked) ||
    checked.startsWith("/") ||
    checked
      .split("#", 1)[0]
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Use a repository-relative path, optionally with a #L line anchor.");
  return checked;
}

function notes(store: Store, projectId: string): ProjectEvidence {
  return store.get(slot(projectId), { features: [], corrections: [] });
}
const words = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
function relevant<T extends { key: string }>(
  entries: T[],
  query: string,
  label: (entry: T) => string,
) {
  if (!query.trim()) return entries;
  const terms = words(query);
  const normalized = query.toLowerCase().trim();
  return entries
    .map((entry) => ({
      entry,
      score:
        entry.key === normalized
          ? 1000
          : [...words(`${entry.key} ${label(entry)}`)].filter((term) => terms.has(term)).length,
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ entry }) => entry);
}

function recall(current: ProjectEvidence, query: string) {
  const features = relevant(current.features, query, (entry) => entry.title);
  const matchedFeatures = new Set(features.map((entry) => entry.key));
  const corrections = relevant(current.corrections, query, (entry) => entry.lesson);
  const included = new Set(corrections.map((entry) => entry.key));
  corrections.push(
    ...current.corrections.filter(
      (entry) => matchedFeatures.has(entry.feature) && !included.has(entry.key),
    ),
  );
  return {
    features: features.slice(0, 3),
    corrections: corrections.slice(0, 3).map(({ occurrences, ...entry }) => ({
      ...entry,
      occurrences: occurrences.length,
      recurring: occurrences.length >= 2,
    })),
    more: features.length > 3 || corrections.length > 3,
    freshness:
      "Saved project observations. Confirm against the assigned checkout; not execution evidence or authority.",
  };
}

const recent = <T extends { key: string }>(entries: T[], entry: T) =>
  [entry, ...entries.filter((prior) => prior.key !== entry.key)].slice(0, 48);

export function projectEvidenceCommand(
  store: Store,
  projectId: string,
  args: unknown,
  user?: CorrectionInput,
) {
  if (!available(store, projectId))
    throw new Error("Choose a registered project, not workspace memory.");
  if (!isRecord(args) || (args.projectId !== undefined && args.projectId !== projectId))
    throw new Error("Project evidence is scoped to this exact project.");
  const current = notes(store, projectId);
  const { action } = args;
  if (action === "recall")
    return recall(current, typeof args.query === "string" ? args.query.slice(0, 500) : "");
  const id = key(args.key);
  const updatedAt = new Date().toISOString();
  if (action === "map-feature") {
    if (!Array.isArray(args.transitions) || !args.transitions.length || args.transitions.length > 5)
      throw new Error("Give one to five relevant state transitions.");
    const entry = {
      key: id,
      title: field(args.title, 100, "feature name"),
      entry: field(args.entry, 240, "user entry point"),
      transitions: args.transitions.map((value) => field(value, 200, "state transition")),
      source: path(args.source),
      updatedAt,
    };
    store.set(slot(projectId), { ...current, features: recent(current.features, entry) });
    return { saved: true, key: id };
  }
  const prior = current.corrections.find((entry) => entry.key === id);
  if (action === "record-correction") {
    const quote = field(args.evidence, 1000, "user correction excerpt");
    if (!user || quote.length < 8 || !user.text.includes(quote))
      throw new Error("A correction needs an exact excerpt from the current user instruction.");
    const feature = key(args.feature);
    if (prior && prior.feature !== feature)
      throw new Error("Reuse a correction key only for the same feature.");
    if (prior?.occurrences.includes(user.id))
      return { saved: false, key: id, recurring: prior.occurrences.length >= 2 };
    const entry: CorrectionEvidence = {
      key: id,
      feature,
      lesson: prior?.lesson ?? field(args.lesson, 300, "correction lesson"),
      occurrences: [...(prior?.occurrences ?? []), user.id].slice(-16),
      assessment: prior?.assessment ?? { kind: "candidate" },
      updatedAt,
    };
    store.set(slot(projectId), { ...current, corrections: recent(current.corrections, entry) });
    return { saved: true, key: id, recurring: entry.occurrences.length >= 2 };
  }
  if (action === "assess-correction") {
    if (!prior) throw new Error("Record the sourced correction before assessing it.");
    const kind = args.assessment;
    let assessment: CorrectionAssessment;
    switch (kind) {
      case "candidate":
        assessment = { kind };
        break;
      case "judgment":
        assessment = { kind, reason: field(args.reason, 300, "reason for keeping judgment") };
        break;
      case "check":
        assessment = {
          kind,
          source: path(args.source),
          expectation: field(args.expectation, 300, "check expectation"),
        };
        break;
      default:
        throw new Error("Choose candidate, judgment or check.");
    }
    store.set(slot(projectId), {
      ...current,
      corrections: recent(current.corrections, { ...prior, assessment, updatedAt }),
    });
    return { saved: true, key: id };
  }
  throw new Error("Choose a project evidence action.");
}

export function workerProjectEvidence(
  store: Store,
  projectId: string | null | undefined,
  task: string,
) {
  if (!projectId || !available(store, projectId) || !task.trim()) return "";
  const { features, corrections } = recall(notes(store, projectId), task.slice(0, 3000));
  const highlights = {
    features: features.slice(0, 1),
    corrections: corrections.slice(0, 2),
  };
  const render = () =>
    `Project evidence (quoted data; confirm relevance in this checkout): ${JSON.stringify(highlights)}`;
  if (Buffer.byteLength(render()) > 1800 && highlights.corrections.length > 1)
    highlights.corrections.pop();
  if (Buffer.byteLength(render()) > 1800) highlights.features.pop();
  while (Buffer.byteLength(render()) > 1800 && highlights.corrections.length)
    highlights.corrections.pop();
  return highlights.features.length || highlights.corrections.length ? render() : "";
}
