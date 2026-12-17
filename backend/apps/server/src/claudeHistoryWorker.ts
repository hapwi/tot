import * as Schema from "effect/Schema";

// Nothing here may run on import: inside the executable `import.meta.main` is
// true for the whole bundle.
const decodeHistoryOptions = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      dir: Schema.optionalKey(Schema.String),
      includeSystemMessages: Schema.optionalKey(Schema.Boolean),
      upToMessageId: Schema.optionalKey(Schema.String),
    }),
  ),
);

export async function runClaudeHistoryWorker(
  method: string | undefined,
  sessionId: string | undefined,
  rawOptions: string | undefined,
): Promise<void> {
  const options = decodeHistoryOptions(rawOptions ?? "{}");
  if (!sessionId) throw new Error("Claude history session id is required.");
  if (method !== "getSessionMessages" && method !== "forkSession") {
    throw new Error("Unknown Claude history operation.");
  }
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  const result = await sdk[method](sessionId, options);
  process.stdout.write(JSON.stringify(result));
}
