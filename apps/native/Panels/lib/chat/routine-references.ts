import { isRecord } from "../../../../../src/shared/json.ts";

export type RoutineReference = {
  version: 1;
  kind: "tot-routine";
  contextId: string;
  label: string;
  payload: { routineId: string };
};

export function routineReference(id: string, title: string): RoutineReference {
  return {
    version: 1,
    kind: "tot-routine",
    contextId: id,
    label: title,
    payload: { routineId: id },
  };
}

export function isRoutineReference(value: unknown): value is RoutineReference {
  return (
    isRecord(value) &&
    value.version === 1 &&
    value.kind === "tot-routine" &&
    typeof value.label === "string" &&
    typeof value.contextId === "string" &&
    /^routine-[a-f0-9]{40}$/.test(value.contextId) &&
    isRecord(value.payload) &&
    value.payload.routineId === value.contextId
  );
}

const link = /\[([^\]\n]+)\]\(t3-context:\/\/v1\/tot-routine\/(routine-[a-f0-9]{40})\)/g;
export function routineMessage(text: string) {
  const cards = [...text.matchAll(link)].map((match) => routineReference(match[2]!, match[1]!));
  return { text: cards.length ? text.replace(link, "").trim() : text, cards };
}

export function withRoutineLinks(text: string, records: readonly unknown[]) {
  const cards = records.filter(isRoutineReference);
  if (!cards.length) return text;
  const links = cards.map(
    (card) =>
      `[${card.label.replace(/[[\]\\\r\n]/g, " ").trim() || "Scheduled routine"}](t3-context://v1/tot-routine/${card.contextId})`,
  );
  return [text.trim() || "Show me the selected routines and their recent results.", ...links].join(
    "\n\n",
  );
}
