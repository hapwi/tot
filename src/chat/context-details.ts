// Only fixed labels and counters may leave the host. Never expose provider
// strings, schemas, prompts or arguments, even in the downloadable report.
export type Detail = { label: string; count: number; chars: number };
export class ContextSizes {
  sizes = new Map<string, number>();
  details = new Map<string, Map<string, Detail>>();

  add(label: string, part: string, value: unknown, count = 1) {
    const chars = (typeof value === "string" ? value : JSON.stringify(value))?.length ?? 0;
    if (chars || count === 0) this.addSize(label, part, chars, count);
  }

  addSize(label: string, part: string, chars: number, count: number) {
    if (!chars && !count) return;
    this.sizes.set(label, (this.sizes.get(label) ?? 0) + chars);
    let group = this.details.get(label);
    if (!group) this.details.set(label, group = new Map());
    const prev = group.get(part);
    group.set(part, { label: part, count: (prev?.count ?? 0) + count, chars: (prev?.chars ?? 0) + chars });
  }
}

export function toolGroup(name: string) {
  if (/^(tot_browser_|preview_)/.test(name)) return "Browser";
  if (/^(tot_(worker_|thread_|project_assignment|agent_control|act_as)|delegate_task|task_)/.test(name)) return "Coordination";
  if (/^(tot_(pr_|pull_requests)|\w*pull_request|\w*issue)/.test(name)) return "Code review";
  if (/^tot_(project_|worktree_)/.test(name)) return "Projects";
  if (/^(html_|tot_attach_|device_)/.test(name)) return "Media & devices";
  if (/^tot_(terminal|process|run$)/.test(name)) return "Commands";
  if (/^(tot_routine|\w*scheduled_task)/.test(name)) return "Routines";
  if (/^tot_(remember|skills|shadcn_|context)/.test(name)) return "Knowledge";
  return "Other tools";
}

// Codex emits incremental additional_tools patches. An update to one
// definition replaces that entry, without dropping or recounting its peers.
type Definition = { name?: string; type?: string; tools?: Definition[] };
export class ToolCatalog {
  private entries = new Map<string, { group: string; chars: number }>();

  update(tools: Definition[]) {
    for (const entry of tools) {
      const namespace = Array.isArray(entry.tools) ? entry.name : undefined;
      for (const tool of entry.tools ?? [entry]) {
        const name = tool.name ?? tool.type ?? "";
        const group = namespace === "mcp__tot" || namespace === "mcp__tot_direct"
          ? toolGroup(name) : namespace === "mcp__cua_repl" ? "Computer use"
          : namespace?.startsWith("mcp__") ? "Connected apps" : "Provider tools";
        this.entries.set(JSON.stringify([namespace, name]), { group, chars: JSON.stringify(tool).length });
      }
    }
  }

  include(report: ContextSizes) {
    for (const { group, chars } of this.entries.values()) {
      report.addSize("Tool catalog", group, chars, 1);
    }
  }
}
