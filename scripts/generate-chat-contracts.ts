import { readFileSync, writeFileSync } from "node:fs";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

type JsonSchema =
  | boolean
  | {
      not?: JsonSchema;
      $ref?: string;
      type?: string | string[];
      const?: unknown;
      enum?: unknown[];
      anyOf?: JsonSchema[];
      oneOf?: JsonSchema[];
      allOf?: JsonSchema[];
      properties?: Record<string, JsonSchema>;
      required?: string[];
      additionalProperties?: JsonSchema;
      items?: JsonSchema;
      prefixItems?: JsonSchema[];
    };
type Document = { schema: JsonSchema; definitions: Record<string, JsonSchema> };
type RpcSchema = { success?: unknown };
type Rpc = { payloadSchema: unknown; successSchema: RpcSchema };
const prepared = resolve(process.argv[2] ?? "");
const pin = JSON.parse(
  readFileSync(new URL("../vendor/tot-chat/SOURCE.json", import.meta.url), "utf8"),
) as { commit: string };
if (!basename(prepared).startsWith(pin.commit + "-"))
  throw new Error("Pass a prepared Tot Chat source directory at the recorded upstream commit.");
const source = resolve(prepared, "packages/contracts/src/rpc.ts");
const contracts = (await import(pathToFileURL(source).href)) as {
  WsRpcGroup: { requests: Map<string, Rpc> };
};
const schema = (await import(
  pathToFileURL(resolve(prepared, "packages/contracts/node_modules/effect/dist/Schema.js")).href
)) as { toJsonSchemaDocument: (schema: unknown) => Document };
const methods = [
  "server.getConfig",
  "server.refreshProviders",
  "server.updateSettings",
  "projects.mutate",
  "orchestration.getThreadProjection",
  "orchestration.dispatchCommand",
  "orchestration.subscribeThread",
  "orchestration.subscribeShell",
  "subscribeServerConfig",
  "attachments.createUploadUrl",
];
const identifier = (name: string) => name.replace(/[^a-zA-Z0-9_]/g, "_");
const shared = new Map<string, string>();
const shapes: string[] = [];
function render(node: JsonSchema, prefix: string): string {
  if (node === true) return "unknown";
  if (node === false) return "never";
  if (!Object.keys(node).length) return "unknown";
  if (node.not && typeof node.not === "object" && node.not.type === "null")
    return "Exclude<JsonValue, null>";
  if (node.$ref) return prefix + identifier(decodeURIComponent(node.$ref.split("/").at(-1)!));
  if ("const" in node) return JSON.stringify(node.const);
  if (node.enum) return node.enum.map((value) => JSON.stringify(value)).join(" | ") || "never";
  const union = node.anyOf ?? node.oneOf;
  if (union) return `(${union.map((part) => render(part, prefix)).join(" | ")})`;
  if (node.allOf) return `(${node.allOf.map((part) => render(part, prefix)).join(" & ")})`;
  if (Array.isArray(node.type))
    return `(${node.type.map((type) => render({ ...node, type }, prefix)).join(" | ")})`;
  if (node.type === "null") return "null";
  if (node.type === "string" || node.type === "boolean") return node.type;
  if (node.type === "number" || node.type === "integer") return "number";
  if (node.type === "array")
    return node.prefixItems
      ? `[${node.prefixItems.map((item) => render(item, prefix)).join(", ")}]`
      : `Array<${render(node.items ?? true, prefix)}>`;
  if (node.type === "object" || node.properties) {
    const fields = Object.entries(node.properties ?? {})
      .map(
        ([key, value]) =>
          `${JSON.stringify(key)}${node.required?.includes(key) ? "" : "?"}: ${render(value, prefix)}`,
      )
      .join("; ");
    const extra =
      node.additionalProperties === false
        ? ""
        : `[key: string]: ${render(node.additionalProperties ?? true, prefix)}; `;
    const body = `{${extra}${fields}}`;
    if (body.length < 100) return body;
    let alias = shared.get(body);
    if (!alias) {
      alias = `ChatRecord${shared.size}`;
      shared.set(body, alias);
      shapes.push(`type ${alias} = ${body};`);
    }
    return alias;
  }
  throw new Error(`Unsupported schema ${JSON.stringify(node)}`);
}
const declarations: string[] = [];
function emit(value: unknown, name: string): string {
  const doc = schema.toJsonSchemaDocument(value);
  const prefix = name + "_";
  for (const [key, definition] of Object.entries(doc.definitions))
    declarations.push(`type ${prefix + identifier(key)} = ${render(definition, prefix)};`);
  declarations.push(`export type ${name} = ${render(doc.schema, prefix)};`);
  return name;
}
const entries = methods.map((method, index) => {
  const rpc = contracts.WsRpcGroup.requests.get(method);
  if (!rpc) throw new Error(`Missing native RPC ${method}`);
  const input = emit(rpc.payloadSchema, `ChatInput${index}`);
  const stream = "success" in rpc.successSchema;
  const output = stream ? "void" : emit(rpc.successSchema, `ChatOutput${index}`);
  const event = stream ? emit(rpc.successSchema.success, `ChatEvent${index}`) : "never";
  return `${JSON.stringify(method)}: {input: ${input}; output: ${output}; event: ${event}}`;
});
const digest = createHash("sha256").update(readFileSync(source)).digest("hex");
writeFileSync(
  "src/shared/chat-contracts.ts",
  `// Generated from pinned Tot Chat RPC schemas by scripts/generate-chat-contracts.ts.\n// Upstream ${pin.commit}; RPC source SHA256 ${digest}.\nimport type {JsonValue} from './json.ts';\n${shapes.join("\n")}\n${declarations.join("\n")}\nexport type ChatMethods = {${entries.join(";\n")}};\n`,
);
