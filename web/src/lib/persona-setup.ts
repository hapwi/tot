/** The persona a sent message called, read from its hidden note. */
export function actAsNote(
  text: string,
): { create: true } | { invoke: string; name: string } | null {
  const match = /<tot-act-as>([\s\S]*?)<\/tot-act-as>\s*$/.exec(text);
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]!) as { create?: boolean; invoke?: string; name?: string };
    if (value.create) return { create: true };
    return typeof value.invoke === "string"
      ? { invoke: value.invoke, name: value.name ?? value.invoke }
      : null;
  } catch {
    return null;
  }
}

export type PersonaSetup = { phase: "setup" } | { phase: "saved"; id: string; name: string };
type SetupItem = {
  id: string;
  type: string;
  text?: string;
  runId?: string | null;
  status?: string;
  toolName?: string | null;
  input?: unknown;
  output?: unknown;
  createdBy?: string;
};
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
function savedPersona(value: unknown, id: string, depth = 0): { id: string; name: string } | null {
  if (depth > 3) return null;
  if (typeof value === "string") {
    try {
      return savedPersona(JSON.parse(value), id, depth + 1);
    } catch {
      return null;
    }
  }
  const record = object(value);
  if (record?.isError === true) return null;
  if (
    record?.id === id &&
    typeof record.name === "string" &&
    typeof record.instructions === "string"
  )
    return { id, name: record.name };
  if (record?.structuredContent) return savedPersona(record.structuredContent, id, depth + 1);
  const content = Array.isArray(value) ? value : record?.content;
  if (Array.isArray(content))
    for (const block of content) {
      const item = object(block);
      if (item?.type === "text") {
        const saved = savedPersona(item.text, id, depth + 1);
        if (saved) return saved;
      }
    }
  return null;
}

/** Setup framing follows the explicit creation note and a successful native save, never reply prose. */
export function personaSetupMessages(items: readonly SetupItem[]) {
  const result = new Map<string, PersonaSetup>();
  let setup: PersonaSetup | null = null;
  let setupRun: string | null = null;
  let savedRun: string | null = null;
  let savedMessage: string | null = null;
  for (const item of items) {
    if (item.type === "user_message" && (item.createdBy === undefined || item.createdBy === "user")) {
      const note = actAsNote(item.text ?? "");
      if (note && "create" in note) {
        setup = { phase: "setup" };
        setupRun = item.runId ?? null;
        savedRun = null;
        savedMessage = null;
      } else setup = null;
    }
    const input = object(item.input);
    if (
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      /(?:^|[_.:/-])tot_act_as$/.test(item.toolName ?? "") &&
      input?.action === "save" &&
      typeof input.id === "string"
    ) {
      const saved = savedPersona(item.output, input.id);
      if (saved) {
        setup = { phase: "saved", ...saved };
        savedRun = item.runId ?? null;
        savedMessage = null;
      }
    }
    if (!setup) continue;
    if (item.type === "assistant_message" && !/^\s*\[\[act-as:/.test(item.text ?? "")) {
      if (setup.phase === "setup" && setupRun && item.runId !== setupRun) continue;
      if (setup.phase === "saved" && item.runId !== savedRun) continue;
      if (setup.phase === "saved" && savedMessage) result.set(savedMessage, { phase: "setup" });
      result.set(item.id, setup);
      if (setup.phase === "saved") savedMessage = item.id;
    }
  }
  return result;
}
