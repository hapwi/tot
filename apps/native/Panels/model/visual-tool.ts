// Tool naming follows T3 Code's t3McpToolPresentation (MIT, vendor/t3/LICENSE).
export function isHtmlRenderTool(toolName: string | null | undefined) {
  const name = toolName?.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
  if (!name) return false;
  return (
    name === "html_render" ||
    /^(?:tot[.:/]|mcp__tot__)html_render$/i.test(name) ||
    /^mcp__t3[-_]?code__html_render$/i.test(name) ||
    /^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__|[-_.:/ ]|\s*·\s*)html_render$/i.test(name) ||
    /^t3-code-.+_html_render$/i.test(name)
  );
}
