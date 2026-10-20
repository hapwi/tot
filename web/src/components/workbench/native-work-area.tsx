import { createContext, type ReactNode } from "react";
import type { Surface, WorkbenchState } from "@/lib/workbench";
import { useAddOptions, type AddContext } from "./add-surface-menu";
import { useStoreSelector } from "@/state/selectors";
import { PullRequestCard } from "@/components/pull-request-card";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

export type NativeWorkArea = {
  bench: WorkbenchState;
  add: AddContext;
  render: (surface: Surface) => ReactNode;
  visibility: (open: boolean, id: string | null) => void;
  /** T3 closed these tabs and selected `activeId` (a Tot view) or something of its own (`null`). */
  closed: (ids: string[], activeId: string | null) => void;
};
export const NativeWorkAreaContext = createContext<NativeWorkArea | null>(null);
export const nativeWorkAreaViews = ["files", "changes", "changelog", "pull-requests"] as const;
export type NativeWorkAreaView = (typeof nativeWorkAreaViews)[number];

/** Cross-instance project selection inside T3's native surface, never the coordinator workspace. */
export function ConnectedProjectPicker({
  view,
  context,
}: {
  view: NativeWorkAreaView;
  context: AddContext;
}) {
  const options = useAddOptions(view === "pull-requests" ? "files" : view, context) ?? [];
  const pullRequests = useStoreSelector((state) => state.pullRequests);
  if (view === "pull-requests")
    return (
      <div
        data-work-area-ready="true"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
      >
        {pullRequests.length ? (
          pullRequests.map((pr) => <PullRequestCard key={pr.id} pr={pr} />)
        ) : (
          <p className="text-sm text-muted-foreground">
            No linked pull requests in the connected projects yet.
          </p>
        )}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col p-4">
      <Command className="min-h-0">
        <CommandInput placeholder={`Choose a project for ${view === "changes" ? "Diff" : view}…`} />
        <CommandList>
          <CommandEmpty>No connected projects match.</CommandEmpty>
          <CommandGroup>
            {options.map((option) => (
              <CommandItem key={option.id} value={option.label} onSelect={option.run}>
                {option.icon}
                {option.label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  );
}
