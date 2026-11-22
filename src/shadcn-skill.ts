import { readFile } from "node:fs/promises";
import type { McpTool } from "./shared/worker-mcp.ts";

const root = new URL("../vendor/shadcn/", import.meta.url);
const documents = [
  "SKILL.md",
  "cli.md",
  "customization.md",
  "design-system.md",
  "design-system-page.md",
  "mcp.md",
  "registry.md",
  "rules/base-vs-radix.md",
  "rules/chat.md",
  "rules/composition.md",
  "rules/forms.md",
  "rules/icons.md",
  "rules/styling.md",
  "assets/showcase/color-pair.tsx",
  "assets/showcase/preview-states.css",
  "assets/showcase/state-matrix.tsx",
  "scripts/showcase-coverage.mjs",
];

export const shadcnSkillTool: McpTool = {
  name: "tot_shadcn_skill",
  description:
    "Read the bundled official shadcn/ui skill. Start with SKILL.md when the user asks for shadcn, or for relevant frontend work in a package configured with shadcn's components.json. Load linked references by filename as needed. The skill works without a provider plugin or a local skill install.",
  inputSchema: {
    type: "object",
    properties: { document: { type: "string", enum: documents, default: "SKILL.md" } },
    additionalProperties: false,
  },
};

export async function readShadcnSkill(args: Record<string, unknown>) {
  const document = args.document === undefined ? "SKILL.md" : args.document;
  if (
    Object.keys(args).some((key) => key !== "document") ||
    typeof document !== "string" ||
    !documents.includes(document)
  )
    throw new Error("Choose a bundled shadcn skill document.");
  const [text, sourceJson] = await Promise.all([
    readFile(new URL(document, root), "utf8"),
    readFile(new URL("SOURCE.json", root), "utf8"),
  ]);
  const source = JSON.parse(sourceJson) as { repository: string; commit: string; directory: string };
  const url = `${source.repository}/blob/${source.commit}/${source.directory}/${document}`;
  return {
    structuredContent: { document, source: url },
    content: [{ type: "text", text }],
  };
}
