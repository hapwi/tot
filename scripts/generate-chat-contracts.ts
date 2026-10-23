import { readFileSync, writeFileSync } from "node:fs";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

import { createSchemaTypes, type JsonSchema } from "./schema-types.ts";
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
  "assets.createUrl",
  "orchestration.getTurnItem",
  "orchestration.subscribeCommandOutput",
  "server.updateProvider",
  "preview.open",
  "preview.navigate",
  "preview.adjust",
  "preview.refresh",
  "preview.close",
  "preview.list",
  "subscribePreviewEvents",
];
const { render, identifier, declarations: shapes } = createSchemaTypes();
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
