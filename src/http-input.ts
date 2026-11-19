import { coordinatorTools } from "./provider/coordinator.ts";
import { isRecord } from "./shared/json.ts";
import type { TotToolArguments, TotToolName } from "./shared/tool-contracts.ts";
import type { RouteInput } from "./shared/routing.ts";
import type { ClientAnswer } from "./shared/client-answers.ts";

/** Validate the public catalog at the HTTP boundary; ownership checks remain in each service. */
function matches(schema: unknown, value: unknown, root = false, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof schema === "boolean") return schema;
  if (!isRecord(schema)) return false;
  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((part) => matches(part, value, false, depth + 1))
  )
    return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  if (Array.isArray(schema.type))
    return schema.type.some((type) => matches({ ...schema, type }, value, root, depth + 1));
  switch (schema.type) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
    case "integer":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        (schema.type !== "integer" || Number.isInteger(value)) &&
        (typeof schema.minimum !== "number" || value >= schema.minimum) &&
        (typeof schema.maximum !== "number" || value <= schema.maximum)
      );
    case "array":
      return (
        Array.isArray(value) &&
        (typeof schema.maxItems !== "number" || value.length <= schema.maxItems) &&
        value.every((item) => matches(schema.items ?? true, item, false, depth + 1))
      );
    case "object": {
      if (!isRecord(value)) return false;
      const properties = isRecord(schema.properties) ? schema.properties : {};
      if (
        Array.isArray(schema.required) &&
        schema.required.some((key) => typeof key !== "string" || !Object.hasOwn(value, key))
      )
        return false;
      return Object.entries(value).every(([key, entry]) =>
        Object.hasOwn(properties, key)
          ? matches(properties[key], entry, false, depth + 1)
          : root ||
            schema.additionalProperties === undefined ||
            matches(schema.additionalProperties, entry, false, depth + 1),
      );
    }
    default:
      return schema.type === undefined;
  }
}
export function toolInput<K extends TotToolName>(name: K, value: unknown): TotToolArguments[K] {
  const schema = coordinatorTools.find((tool) => tool.name === name)?.inputSchema;
  // HTTP callers carry the coordinator binding beside the catalog arguments.
  if (!matches(schema, value, true)) throw new Error(`Invalid ${name} request fields.`);
  return value as TotToolArguments[K];
}
export function strings<R extends string, O extends string = never>(
  value: Record<string, unknown>,
  required: readonly R[],
  optional: readonly O[] = [],
): Record<string, unknown> & Record<NoInfer<R>, string> & Partial<Record<NoInfer<O>, string>> {
  for (const key of required)
    if (typeof value[key] !== "string") throw new Error(`Provide ${key}.`);
  for (const key of optional)
    if (value[key] !== undefined && typeof value[key] !== "string")
      throw new Error(`Invalid ${key}.`);
  return value as Record<string, unknown> &
    Record<NoInfer<R>, string> &
    Partial<Record<NoInfer<O>, string>>;
}
export const bindingInput = (value: Record<string, unknown>) =>
  strings(value, ["workId", "coordinatorRunId"], ["sourceWorkId"]);
export function routeInput(value: Record<string, unknown>): RouteInput {
  const fields = strings(value, ["workId", "coordinatorRunId"], ["sourceWorkId", "environmentId"]);
  let manualContinuation: RouteInput["manualContinuation"];
  if (value.manualContinuation != null) {
    if (!isRecord(value.manualContinuation)) throw new Error("Invalid continuation receipt.");
    const { runId, itemId } = strings(value.manualContinuation, ["runId", "itemId"]);
    manualContinuation = { runId, itemId };
  }
  return { ...toolInput("tot_route", value), ...fields, manualContinuation };
}
export function selectionInput(value: Record<string, unknown>) {
  const fields = strings(value, ["providerId", "modelId"], ["runtimeMode", "environmentId"]);
  const options = value.options;
  if (
    options !== undefined &&
    (!isRecord(options) ||
      Object.values(options).some(
        (entry) => typeof entry !== "string" && typeof entry !== "boolean",
      ))
  )
    throw new Error("Invalid model options.");
  return { ...fields, options: options as Record<string, string | boolean> | undefined };
}
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

export function answerInput(value: Record<string, unknown>) {
  const { key, decision, schemaHash } = strings(value, ["key"], ["decision", "schemaHash"]);
  const decisions = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"] as const;
  const chosen = decisions.find((choice) => choice === decision);
  if (decision !== undefined && !chosen) throw new Error("Invalid provider decision.");
  const answers = value.answers;
  if (
    answers !== undefined &&
    (!isRecord(answers) ||
      Object.values(answers).some(
        (answer) =>
          typeof answer !== "string" &&
          !stringList(answer) &&
          !(isRecord(answer) && stringList(answer.answers)),
      ))
  )
    throw new Error("Invalid provider answers.");
  return {
    key,
    decision: chosen,
    schemaHash,
    answers: answers as Record<string, ClientAnswer> | undefined,
  };
}
export function messageInput(value: Record<string, unknown>) {
  const fields = strings(value, ["id", "text"], ["goalWorkId", "clientToken"]);
  for (const key of ["replyTo", "replyToMessageId"])
    if (value[key] != null && typeof value[key] !== "string")
      throw new Error("Invalid reply target.");
  if (
    value.photos !== undefined &&
    (!Array.isArray(value.photos) || value.photos.some((photo) => typeof photo !== "string"))
  )
    throw new Error("Invalid attachments.");
  return {
    ...fields,
    photos: value.photos as string[] | undefined,
    replyTo: value.replyTo as string | null | undefined,
    replyToMessageId: value.replyToMessageId as string | null | undefined,
  };
}
export function objectInput(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected a request object.");
  return value;
}

export function optionalBoolean(input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key];
  if (value !== undefined && typeof value !== "boolean") throw new Error(`Invalid ${key}.`);
  return value;
}
