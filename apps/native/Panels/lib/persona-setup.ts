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

export type PersonaSetup = {
  flowId: string;
  anchorId: string;
  contentId: string;
  requestId?: string;
  phase: "creating" | "input" | "review" | "draft" | "saved" | "failed";
  id?: string;
  name?: string;
  updating?: boolean;
  savedVersion?: string;
};
export type SetupPersona = { id: string; name: string; updatedAt: string };
type SetupItem = {
  id: string;
  type: string;
  text?: string;
  runId?: string | null;
  status?: string;
  streaming?: boolean;
  startedAt?: string | null;
  toolName?: string | null;
  input?: unknown;
  output?: unknown;
  createdBy?: string;
  questionAnswer?: unknown;
  requestId?: string;
};
const object = (value: unknown): Record<string, unknown> | null => {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
};
function savedPersona(value: unknown, id: string, depth = 0): { id: string; name: string } | null {
  if (depth > 5) return null;
  const record = object(value);
  if (record?.isError === true) return null;
  if (
    record?.id === id &&
    typeof record.name === "string" &&
    typeof record.instructions === "string"
  )
    return { id, name: record.name };
  for (const key of ["structuredContent", "result", "persona"])
    if (record?.[key]) {
      const saved = savedPersona(record[key], id, depth + 1);
      if (saved) return saved;
    }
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
const creationIntent = (text: string) =>
  /\b(?:create|make|build|design|add|set up|setup)\b[^\n]{0,100}\bpersona\b/i.test(text);
const editIntent = (text: string) =>
  /^(?:no[,.]?\s+)?(?:please\s+)?(?:update|improve|change|edit|refine|revise|make)\b/i.test(text);
const answerIntent = (text: string) =>
  /^(?:retry|yes|no|ok(?:ay)?|sure|save|confirm|approve|looks good|go ahead|please|daily|weekly|every|use|keep|make|update|change|improve|instead|add|remove|it should)\b/i.test(
    text,
  );
const unrelatedIntent = (text: string) =>
  /^(?:please\s+)?(?:set up|schedule|check|show|what(?:\x27s| is| was)?|tell|open|run)\b[^\n]{0,100}\b(?:routine|score|weather|calendar|email|project|browser)\b/i.test(
    text,
  ) && !/\b(?:persona|skill)\b/i.test(text);
const mentions = (text: string, value: string) => text.toLowerCase().includes(value.toLowerCase());
type Flow = Omit<PersonaSetup, "anchorId" | "contentId"> & {
  anchorId?: string;
  contentId?: string;
  messages: string[];
  runId?: string | null;
  startedAt?: string | null;
};

/** One setup flow owns one stable card. Prose can describe a draft, but never proves a save. */
export function personaSetupMessages(
  items: readonly SetupItem[],
  personas: readonly SetupPersona[] = [],
) {
  const flows: Flow[] = [];
  let flow: Flow | null = null;
  let recentSaved: Flow | null = null;
  let latestUser: SetupItem | null = null;
  const begin = (item: SetupItem): Flow => {
    const created: Flow = {
      flowId: item.id,
      phase: "creating",
      messages: [],
      runId: item.runId,
      startedAt: item.startedAt,
    };
    flows.push(created);
    return created;
  };
  for (const item of items) {
    if (
      item.type === "user_message" &&
      (item.createdBy === undefined || item.createdBy === "user")
    ) {
      latestUser = item;
      const text = item.text ?? "",
        note = actAsNote(text);
      if ((note && "create" in note) || creationIntent(text)) {
        flow = begin(item);
        recentSaved = null;
      } else if ((note && "invoke" in note) || unrelatedIntent(text)) {
        flow = null;
        recentSaved = null;
      } else if (recentSaved && editIntent(text) && /\b(?:it|persona|skill)\b/i.test(text)) {
        flow = recentSaved;
        flow.phase = "creating";
        flow.updating = true;
        flow.runId = item.runId;
        flow.startedAt = item.startedAt;
      } else if (
        flow &&
        flow.phase !== "saved" &&
        (answerIntent(text) || flow.phase === "input" || flow.phase === "review")
      ) {
        flow.phase = "creating";
        flow.runId = item.runId;
        flow.startedAt = item.startedAt;
      } else {
        flow = null;
        recentSaved = null;
      }
    }
    const input = object(item.input);
    if (
      ["dynamic_tool", "mcp_tool_call"].includes(item.type) &&
      /(?:^|[_.:/-])tot_act_as$/.test(item.toolName ?? "") &&
      input?.action === "save" &&
      typeof input.id === "string" &&
      (!flow?.runId || item.runId === flow.runId)
    ) {
      if (!flow) flow = begin(latestUser ?? item);
      flow.runId = item.runId;
      flow.id = input.id;
      if (typeof input.name === "string") flow.name = input.name;
      const saved = item.status === "completed" ? savedPersona(item.output, input.id) : null;
      if (saved) {
        Object.assign(flow, saved, { phase: "saved", savedVersion: `receipt:${item.id}` });
        recentSaved = flow;
      } else if (
        item.status === "failed" ||
        item.status === "cancelled" ||
        object(item.output)?.isError === true
      )
        flow.phase = "failed";
    }
    if (!flow) continue;
    if (item.type === "error" && (!flow.runId || item.runId === flow.runId)) flow.phase = "failed";
    if (
      item.type === "user_input_request" &&
      item.questionAnswer === undefined &&
      (!flow.runId || item.runId === flow.runId)
    ) {
      flow.phase = "input";
      flow.requestId = item.requestId;
    }
    if (item.type !== "assistant_message" || /^\s*\[\[act-as:/.test(item.text ?? "")) continue;
    if (flow.runId && item.runId !== flow.runId) continue;
    flow.anchorId ??= item.id;
    flow.contentId = item.id;
    flow.messages.push(item.id);
    const text = item.text ?? "";
    if (flow.phase !== "saved" && flow.phase !== "failed") {
      if (item.streaming || item.status === "running") flow.phase = "creating";
      else if (
        /\b(?:review|approve|confirm)\b/i.test(text) &&
        /\b(?:persona|draft|skill|save|saving)\b/i.test(text)
      )
        flow.phase = "review";
      else if (/\?\s*$/.test(text) || flow.phase === "input") flow.phase = "input";
      else if (item.status === "completed" || item.streaming === false) flow.phase = "draft";
    }
    if (flow.phase !== "saved" && flow.startedAt && Number.isFinite(Date.parse(flow.startedAt))) {
      const saved = personas.filter(
        (persona) =>
          Date.parse(persona.updatedAt) >= Date.parse(flow!.startedAt!) &&
          (flow!.id === persona.id ||
            mentions(text, persona.name) ||
            mentions(text, `/${persona.id}`)),
      );
      if (saved.length === 1) {
        Object.assign(flow, {
          id: saved[0]!.id,
          name: saved[0]!.name,
          phase: "saved",
          savedVersion: `catalog:${saved[0]!.id}:${saved[0]!.updatedAt}`,
        });
        recentSaved = flow;
      }
    }
  }
  const result = new Map<string, PersonaSetup>();
  for (const value of flows) {
    if (!value.anchorId || !value.contentId) continue;
    const { messages, runId: _runId, startedAt: _startedAt, ...state } = value;
    for (const id of messages) result.set(id, state as PersonaSetup);
  }
  return result;
}
