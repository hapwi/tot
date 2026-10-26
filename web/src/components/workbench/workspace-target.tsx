import { useId } from "react";
import { FolderGit2Icon, GitBranchIcon } from "@/components/icons";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { targetId, type ChangeTarget } from "@/lib/workbench";
import type { WorkspaceTarget } from "@/lib/workbench-bridge";
import { LoadError, useWorkbenchJson } from "./code-view";

const TAIL = 12;

/** Shortens in the middle so a branch keeps its distinguishing end; the whole text stays in `title`. */
function MiddleTruncate({ text, className }: { text: string; className?: string }) {
  const split = text.length > TAIL * 2 ? text.length - TAIL : text.length;
  return (
    <span title={text} className={`flex min-w-0 ${className ?? ""}`}>
      <span className="min-w-0 truncate">{text.slice(0, split)}</span>
      {split < text.length && <span className="shrink-0">{text.slice(split)}</span>}
    </span>
  );
}

const WorkspaceIcon = ({ kind }: { kind: ChangeTarget["kind"] }) =>
  kind === "checkout" ? (
    <FolderGit2Icon aria-hidden className="size-3.5 text-muted-foreground" />
  ) : (
    <GitBranchIcon aria-hidden className="size-3.5 text-muted-foreground" />
  );

/** What is shown when the service has not named the workspace (yet). */
const fallbackLabel = (target: ChangeTarget) =>
  target.kind === "checkout" ? "Project checkout" : "Thread workspace";

/** Paths are resolved by the service from a supported T3 thread and the Git inventory. */
export function WorkspacePicker({
  projectId,
  target,
  onChange,
}: {
  projectId: string;
  target: ChangeTarget;
  onChange: (target: ChangeTarget) => void;
}) {
  const result = useWorkbenchJson<{ targets: WorkspaceTarget[] }>(
    `/api/workbench/targets?projectId=${encodeURIComponent(projectId)}`,
  );
  const selected = targetId(target);
  const triggerId = useId();
  const known = result.data?.targets.find((item) => item.id === selected);
  const options: { value: string; kind: ChangeTarget["kind"]; title: string; branch?: string }[] =
    result.data?.targets.map((item) => ({
      value: item.id,
      kind: item.kind,
      title: item.title,
      branch: item.branch,
    })) ?? [];
  if (!known) options.unshift({ value: selected, kind: target.kind, title: fallbackLabel(target) });
  const current = options.find((item) => item.value === selected)!;
  // The branch leads when the service reported one; otherwise the plain kind of workspace does.
  const primary = current.branch || current.title;
  const tooltip = [current.title, current.branch].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0">
      <label htmlFor={triggerId} className="sr-only">
        Workspace
      </label>
      <Select
        value={selected}
        onValueChange={(value) =>
          onChange(
            value === "checkout"
              ? { kind: "checkout" }
              : { kind: "thread", threadId: value.slice(7) },
          )
        }
      >
        <SelectTrigger
          id={triggerId}
          size="sm"
          aria-label={`Workspace: ${tooltip}`}
          title={tooltip}
          className="w-fit max-w-[min(100%,18rem)] min-w-0 *:data-[slot=select-value]:min-w-0"
        >
          <SelectValue>
            <span className="flex min-w-0 items-center gap-1.5">
              <WorkspaceIcon kind={current.kind} />
              <MiddleTruncate text={primary} className="text-xs" />
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          position="popper"
          align="end"
          className="w-80 max-w-[calc(100vw-1rem)] min-w-(--radix-select-trigger-width)"
        >
          <SelectGroup>
            {options.map((item) => (
              <SelectItem
                key={item.value}
                value={item.value}
                textValue={[item.title, item.branch].filter(Boolean).join(" · ")}
                className="min-w-0 *:last:min-w-0"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5 text-ui">
                    <WorkspaceIcon kind={item.kind} />
                    <span className="min-w-0 truncate" title={item.title}>
                      {item.title}
                    </span>
                  </span>
                  {item.branch && (
                    <MiddleTruncate
                      text={item.branch}
                      className="pl-5 text-xs text-muted-foreground"
                    />
                  )}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {result.error && <LoadError message={result.error} onRetry={result.reload} />}
    </div>
  );
}
