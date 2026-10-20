export type DocumentContext = { projectId: string; path: string; threadId?: string };

export function documentImageSource(source: string, context: DocumentContext) {
  if (/^https:\/\//i.test(source)) return source;
  if (
    !source ||
    source.startsWith("/") ||
    /^[a-z][a-z\d+.-]*:/i.test(source) ||
    source.includes("\\")
  )
    return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(source.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const parts = context.path.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return `/api/workbench/content?${new URLSearchParams({ projectId: context.projectId, path: parts.join("/"), ...(context.threadId ? { threadId: context.threadId } : {}) })}`;
}

type Node = {
  type: string;
  value?: string;
  children?: Node[];
  url?: string;
  alt?: string;
  depth?: number;
  data?: { hProperties: { width: number } };
};
const attribute = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
    .exec(tag)
    ?.slice(1)
    .find((value) => value !== undefined);
const entities = (text: string) =>
  text.replace(
    /&(amp|lt|gt|quot|apos|#39);/g,
    (_, key: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" })[key] ?? "",
  );

// Convert a small semantic README HTML allowlist into Markdown AST. No raw HTML,
// scripts, handlers, styles or arbitrary attributes enter the rendered document.
function htmlNodes(html: string): Node[] {
  const root: Node = { type: "root", children: [] },
    stack = [{ tag: "", node: root }];
  const safe = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  for (const token of safe.match(/<[^>]*>|[^<]+/g) ?? []) {
    const parent = () => stack.at(-1)!.node.children!;
    if (!token.startsWith("<")) {
      if (token.trim()) parent().push({ type: "text", value: entities(token) });
      continue;
    }
    const tag = /^<\/?([a-z][a-z0-9]*)/i.exec(token)?.[1]?.toLowerCase();
    if (!tag) continue;
    if (token.startsWith("</")) {
      const index = stack.findLastIndex((item) => item.tag === tag);
      if (index > 0) stack.splice(index);
      continue;
    }
    if (tag === "img") {
      const source = attribute(token, "src"),
        width = Number(attribute(token, "width"));
      if (source)
        parent().push({
          type: "image",
          url: entities(source),
          alt: entities(attribute(token, "alt") ?? ""),
          ...(width > 0 ? { data: { hProperties: { width: Math.min(width, 1600) } } } : {}),
        });
      continue;
    }
    if (tag === "br") {
      parent().push({ type: "break" });
      continue;
    }
    const type = /^h[1-6]$/.test(tag)
      ? "heading"
      : (
          {
            p: "paragraph",
            strong: "strong",
            b: "strong",
            em: "emphasis",
            i: "emphasis",
            a: "link",
            blockquote: "blockquote",
          } as Record<string, string>
        )[tag];
    if (!type) continue;
    const node: Node = {
      type,
      children: [],
      ...(type === "heading" ? { depth: Number(tag[1]) } : {}),
      ...(type === "link" ? { url: entities(attribute(token, "href") ?? "") } : {}),
    };
    parent().push(node);
    stack.push({ tag, node });
  }
  return root.children!.map((node) =>
    ["image", "text", "strong", "emphasis", "link"].includes(node.type)
      ? { type: "paragraph", children: [node] }
      : node,
  );
}

export function projectHtmlImages() {
  return (tree: Node) => {
    const visit = (node: Node) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        if (child.type === "html") return htmlNodes(child.value ?? "");
        visit(child);
        return [child];
      });
    };
    visit(tree);
  };
}
