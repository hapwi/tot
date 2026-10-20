import { writeFileSync } from "node:fs";
import { coordinatorTools } from "../src/provider/coordinator.ts";
import { createSchemaTypes, type JsonSchema } from "./schema-types.ts";
const { render, declarations } = createSchemaTypes();
const entries = coordinatorTools.map(
  (tool) => `${JSON.stringify(tool.name)}: ${render(tool.inputSchema as JsonSchema, "")}`,
);
writeFileSync(
  "src/shared/tool-contracts.ts",
  `// Generated from Tot's public MCP tool catalog by scripts/generate-tool-contracts.ts.\n${declarations.join("\n")}\nexport type TotToolArguments = {${entries.join(";\n")}};\nexport type TotToolName = keyof TotToolArguments;\nexport type TotToolCall = {[K in TotToolName]: [name: K, args: TotToolArguments[K]]}[TotToolName];\n`,
);
