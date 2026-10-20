export type JsonSchema =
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

export function createSchemaTypes() {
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

  return { render, identifier, declarations: shapes };
}
