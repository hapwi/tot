// Case format and expectation checks for the coordinator eval. Pure functions: no model calls.

export type EvalCase = {
  id: string;
  /** `bad` reproduces a real mistake, `guard` protects correct behavior, `control` is ordinary work. */
  kind: "bad" | "guard" | "control";
  /** The real mistake or behavior, in one sentence. */
  experience: string;
  /** Prior turns, oldest first. The last entry is the message Tot answers. */
  messages: { role: "user" | "assistant"; content: string }[];
  /** Canned tool results by tool name; anything else gets `{ "ok": true }`. */
  mocks?: Record<string, unknown>;
  expect: {
    /** Each listed tool is called at least once. */
    calls?: string[];
    /** At least one of these tools is called. */
    callsOneOf?: string[];
    /** None of these tools is called. */
    callsMustNot?: string[];
    /** At most this many tool calls in total. */
    maxCalls?: number;
    /** At most this many calls to one tool name. */
    maxCallsPerTool?: number;
    /** Tool name -> argument names that must be present and non-empty on at least one call. */
    argsMust?: Record<string, string[]>;
    /** Case-insensitive regular expressions the final reply must match. */
    textMust?: string[];
    /** Case-insensitive regular expressions the final reply must not match. */
    textMustNot?: string[];
  };
};

export type Transcript = {
  calls: { name: string; input: Record<string, unknown> }[];
  /** The assistant's visible text, all turns joined. */
  text: string;
};

const KINDS = new Set(["bad", "guard", "control"]);

/** Parse one NDJSON file of cases, rejecting anything the runner could not replay. */
export function parseCases(source: string, file = "cases"): EvalCase[] {
  return source
    .split("\n")
    .map((line, index) => [line.trim(), index + 1] as const)
    .filter(([line]) => line && !line.startsWith("//"))
    .map(([line, number]) => {
      const where = `${file}:${number}`;
      let value: EvalCase;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`${where}: not valid JSON`);
      }
      if (!value.id || !/^[a-z0-9-]+$/.test(value.id)) throw new Error(`${where}: id must be kebab-case`);
      if (!KINDS.has(value.kind)) throw new Error(`${where}: kind must be bad, guard or control`);
      if (!value.experience) throw new Error(`${where}: experience is required`);
      const messages = value.messages;
      if (!Array.isArray(messages) || !messages.length || messages.at(-1)?.role !== "user")
        throw new Error(`${where}: messages must end with a user message`);
      if (messages.some((m) => !["user", "assistant"].includes(m.role) || typeof m.content !== "string"))
        throw new Error(`${where}: each message needs a user/assistant role and string content`);
      if (!value.expect || !Object.keys(value.expect).length) throw new Error(`${where}: expect is required`);
      for (const pattern of [...(value.expect.textMust ?? []), ...(value.expect.textMustNot ?? [])])
        new RegExp(pattern, "i");
      return value;
    });
}

/** Every failed expectation, in plain words. An empty list means the case passed. */
export function check(testCase: EvalCase, transcript: Transcript): string[] {
  const { expect } = testCase;
  const failures: string[] = [];
  const names = transcript.calls.map((call) => call.name);
  for (const name of expect.calls ?? [])
    if (!names.includes(name)) failures.push(`expected a call to ${name}`);
  if (expect.callsOneOf?.length && !expect.callsOneOf.some((name) => names.includes(name)))
    failures.push(`expected a call to one of ${expect.callsOneOf.join(", ")}`);
  for (const name of expect.callsMustNot ?? [])
    if (names.includes(name)) failures.push(`must not call ${name}`);
  if (expect.maxCalls !== undefined && names.length > expect.maxCalls)
    failures.push(`made ${names.length} tool calls, at most ${expect.maxCalls} allowed`);
  if (expect.maxCallsPerTool !== undefined) {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [name, count] of counts)
      if (count > expect.maxCallsPerTool)
        failures.push(`called ${name} ${count} times, at most ${expect.maxCallsPerTool} allowed`);
  }
  for (const [name, args] of Object.entries(expect.argsMust ?? {})) {
    const calls = transcript.calls.filter((call) => call.name === name);
    const filled = (value: unknown) =>
      value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length);
    if (!calls.some((call) => args.every((arg) => filled(call.input[arg]))))
      failures.push(`expected ${name} with ${args.join(", ")}`);
  }
  for (const pattern of expect.textMust ?? [])
    if (!new RegExp(pattern, "i").test(transcript.text)) failures.push(`reply must match /${pattern}/i`);
  for (const pattern of expect.textMustNot ?? [])
    if (new RegExp(pattern, "i").test(transcript.text)) failures.push(`reply must not match /${pattern}/i`);
  return failures;
}
