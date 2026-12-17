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

const shadcnSkillTool: McpTool = {
  name: "tot_shadcn_skill",
  description:
    "Read the bundled official shadcn/ui skill. Start with SKILL.md when the user asks for shadcn, or for relevant frontend work in a package configured with shadcn's components.json. Load linked references by filename as needed. The skill works without a provider plugin or a local skill install.",
  inputSchema: {
    type: "object",
    properties: { document: { type: "string", enum: documents, default: "SKILL.md" } },
    additionalProperties: false,
  },
};

const shadcnRegistryTool: McpTool = {
  name: "tot_shadcn_registry",
  description:
    "Browse, search or inspect items in the public shadcn/ui registry. Pass query to search, item to view one exact registry name, or no arguments to browse. For project-specific styles or other registries, use the project's shadcn configuration. This tool only reads the public registry.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", maxLength: 100 },
      item: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,79}$" },
    },
    additionalProperties: false,
  },
};

export const shadcnTools = [shadcnSkillTool, shadcnRegistryTool];

export function isShadcnTool(name: string) {
  return shadcnTools.some((tool) => tool.name === name);
}

export async function callShadcnTool(name: string, args: Record<string, unknown>) {
  if (name === shadcnSkillTool.name) return readShadcnSkill(args);
  const { query, item } = args;
  if (
    name !== shadcnRegistryTool.name ||
    Object.keys(args).some((key) => key !== "query" && key !== "item") ||
    (query !== undefined && (typeof query !== "string" || query.length > 100)) ||
    (item !== undefined &&
      (query !== undefined || typeof item !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(item)))
  )
    throw new Error("Pass a search query or one public shadcn registry item name.");

  // Use the registry library shipped with the host. It needs neither a provider
  // plugin configuration nor a package-runner download in the worker checkout.
  const { searchRegistries, getRegistryItems } = await import("shadcn/registry");
  let result;
  if (typeof item === "string") {
    const [match] = await getRegistryItems([`@shadcn/${item}`]);
    if (!match) throw new Error("This shadcn registry item is unavailable.");
    result =
      Buffer.byteLength(JSON.stringify(match)) <= 64_000
        ? match
        : {
            name: match.name,
            type: match.type,
            files: match.files?.map(({ path, type }) => ({ path, type })),
            note: "Use shadcn view in the project checkout to read the full item.",
          };
  } else {
    result = await searchRegistries(["@shadcn"], {
      query: typeof query === "string" ? query.trim() : undefined,
      limit: 12,
    });
  }
  return {
    structuredContent: result,
    content: [{ type: "text", text: JSON.stringify(result) }],
  };
}

async function readShadcnSkill(args: Record<string, unknown>) {
  const document = args.document === undefined ? "SKILL.md" : args.document;
  if (
    Object.keys(args).some((key) => key !== "document") ||
    typeof document !== "string" ||
    !documents.includes(document)
  )
    throw new Error("Choose a bundled shadcn skill document.");
  const [text, sourceJson] = await Promise.all([
    readFile(new URL(document.endsWith(".tsx") && import.meta.filename.endsWith(".js") ? document + ".txt" : document, root), "utf8"),
    readFile(new URL("SOURCE.json", root), "utf8"),
  ]);
  const source = JSON.parse(sourceJson) as { repository: string; commit: string; directory: string };
  const url = `${source.repository}/blob/${source.commit}/${source.directory}/${document}`;
  return {
    structuredContent: { document, source: url },
    content: [{ type: "text", text }],
  };
}
