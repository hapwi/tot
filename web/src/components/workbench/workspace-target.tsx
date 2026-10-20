import { useId } from "react";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChangeTarget } from "@/lib/workbench";
import type { WorkspaceTarget } from "@/lib/workbench-bridge";
import { LoadError, useWorkbenchJson } from "./code-view";

export const targetId = (target: ChangeTarget) =>
  target.kind === "checkout" ? "checkout" : `thread:${target.threadId}`;
export const workspaceQuery = (projectId: string, target: ChangeTarget) =>
  new URLSearchParams({ projectId, target: targetId(target) }).toString();

/** Paths are resolved by the service from a supported T3 thread and the Git inventory. */
export function WorkspacePicker({
  projectId,
  target,
  onChange,
  compact = false,
}: {
  compact?: boolean;
  projectId: string;
  target: ChangeTarget;
  onChange: (target: ChangeTarget) => void;
}) {
  const result = useWorkbenchJson<{ targets: WorkspaceTarget[] }>(
    `/api/workbench/targets?projectId=${encodeURIComponent(projectId)}`,
  );
  const selected = targetId(target);
  const triggerId = useId();
  const options =
    result.data?.targets.map((item) => ({
      value: item.id,
      label: `${item.title} · ${item.branch}`,
    })) ?? [];
  if (!options.some((item) => item.value === selected))
    options.unshift({
      value: selected,
      label: target.kind === "checkout" ? "Project checkout" : "Selected thread workspace",
    });
  const selectedLabel = options.find((item) => item.value === selected)?.label;
  return (
    <div className={compact ? "min-w-0" : "shrink-0 border-b border-border/70 px-3 py-2"}>
      <FieldGroup>
        <Field orientation="horizontal" className="min-w-0">
          <FieldLabel htmlFor={triggerId} className={compact ? "sr-only" : "shrink-0 flex-none"}>
            Workspace
          </FieldLabel>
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
              aria-label="Project workspace"
              title={selectedLabel}
              className="w-full min-w-0 flex-1 *:data-[slot=select-value]:min-w-0"
            >
              <SelectValue>
                <span className="truncate">{selectedLabel}</span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              className="w-(--radix-select-trigger-width) min-w-0 max-w-[calc(100vw-1rem)]"
            >
              <SelectGroup>
                {options.map((item) => (
                  <SelectItem
                    key={item.value}
                    value={item.value}
                    textValue={item.label}
                    className="min-w-0 *:last:min-w-0"
                  >
                    <span className="min-w-0 whitespace-normal wrap-anywhere">{item.label}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>
      {result.error && <LoadError message={result.error} onRetry={result.reload} />}
    </div>
  );
}
