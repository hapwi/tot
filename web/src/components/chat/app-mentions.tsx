import { useEffect, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { FolderIcon, XIcon } from "@/components/icons";
import type { Project } from "@/lib/api";
import { getJson } from "@/lib/api";
import { describeApp, type CatalogApp } from "@/lib/app-catalog";
import { machineEpoch } from "@/lib/machines";
import {
  appReferenceKey,
  parseAppReferences,
  type AppReference,
} from "../../../../src/shared/app-references.ts";
import type { PluginManagerView } from "../../../../src/shared/provider-plugins.ts";

export type MentionApp = { reference: AppReference; app: CatalogApp };
export type MentionOption = MentionApp | Project;
export const mentionKey = (option: MentionOption) =>
  "reference" in option ? appReferenceKey(option.reference) : `project:${option.id}`;

export function useMentionApps(instanceId: string | null, open: boolean) {
  const epoch = machineEpoch();
  const [state, setState] = useState<{
    instanceId: string | null;
    epoch: number;
    options: MentionApp[];
    loading: boolean;
    error: boolean;
  }>({ instanceId: null, epoch, options: [], loading: false, error: false });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open || !instanceId) return;
    const controller = new AbortController();
    setState({ instanceId, epoch, options: [], loading: true, error: false });
    void getJson<PluginManagerView>(
      `/api/provider-plugins?instanceId=${encodeURIComponent(instanceId)}`,
      { signal: controller.signal },
    )
      .then((view) => {
        if (controller.signal.aborted || machineEpoch() !== epoch) return;
        const options: MentionApp[] = [];
        if (view.instanceId !== instanceId) throw Error("The provider changed.");
        for (const [index, entry] of view.entries.entries()) {
          if (
            !["installed", "configured"].includes(entry.state) ||
            entry.setupRequired ||
            (entry.kind === "app" && entry.runtimeCallable === false)
          )
            continue;
          const app = describeApp(entry, index);
          if (app.unnamed) continue;
          try {
            const reference = parseAppReferences([
              {
                instanceId,
                profileKey: view.profileKey,
                kind: entry.kind,
                id: entry.id,
                name: app.name,
              },
            ])[0]!;
            options.push({ reference, app });
          } catch {
            /* Unsupported metadata cannot become an ambiguous reference. */
          }
        }
        setState({
          instanceId,
          epoch,
          options: options.sort((a, b) => a.app.name.localeCompare(b.app.name)),
          loading: false,
          error: false,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted && machineEpoch() === epoch)
          setState({ instanceId, epoch, options: [], loading: false, error: true });
      });
    return () => controller.abort();
  }, [instanceId, open, epoch, revision]);
  const current = state.instanceId === instanceId && state.epoch === epoch;
  return {
    options: current ? state.options : [],
    loading: open && Boolean(instanceId) && (!current || state.loading),
    error: current && state.error,
    reload: () => setRevision((value) => value + 1),
  };
}

export function AppMentionPicker({
  open,
  id,
  options,
  projects,
  selected,
  loading,
  error,
  onSelect,
  onHighlight,
  onDismiss,
  onRetry,
}: {
  open: boolean;
  id: string;
  options: MentionApp[];
  projects: Project[];
  selected: string;
  loading: boolean;
  error: boolean;
  onSelect: (option: MentionOption) => void;
  onHighlight: (key: string) => void;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (!value) onDismiss();
      }}
    >
      <PopoverAnchor className="pointer-events-none absolute top-0 left-0 size-px" />
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-80 p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (event.target instanceof HTMLTextAreaElement) event.preventDefault();
        }}
      >
        <Command
          label="Projects, apps and plugins"
          shouldFilter={false}
          value={selected}
          onValueChange={onHighlight}
        >
          <span id={`${id}-label`} className="sr-only">
            Projects, apps and plugins
          </span>
          <CommandList id={id} aria-labelledby={`${id}-label`}>
            {projects.length > 0 && (
              <CommandGroup heading="Projects">
                {projects.map((project) => (
                  <CommandItem
                    key={mentionKey(project)}
                    value={mentionKey(project)}
                    onSelect={() => onSelect(project)}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <FolderIcon className="size-4" />
                    <span className="truncate">{project.title}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {loading ? (
              <div className="flex flex-col gap-2 p-3">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : error ? (
              <div className="flex flex-col items-start gap-2 p-3">
                <p className="text-xs text-muted-foreground">
                  Apps could not load for this provider.
                </p>
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Retry
                </Button>
              </div>
            ) : (
              <>
                <CommandEmpty>No matching projects, apps or plugins.</CommandEmpty>
                <CommandGroup heading="Apps & plugins">
                  {options.map((option) => (
                    <CommandItem
                      key={appReferenceKey(option.reference)}
                      value={appReferenceKey(option.reference)}
                      onSelect={() => onSelect(option)}
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      <AppIcon
                        name={option.app.name}
                        icon={option.app.icon}
                        source={option.app.nativeIcon}
                        className="size-7 rounded-md"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{option.app.name}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {option.app.description}
                        </span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {option.reference.kind === "mcp" ? "Server" : option.reference.kind}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function AppMentionChips({
  apps,
  onRemove,
}: {
  apps: readonly AppReference[];
  onRemove?: (app: AppReference) => void;
}) {
  if (!apps.length) return null;
  return (
    <div data-slot="app-references" className="flex min-w-0 flex-wrap gap-1.5">
      {apps.map((reference) => {
        const app = describeApp(
          {
            kind: reference.kind,
            id: reference.id,
            name: reference.name,
            state: "installed",
            scope: "user",
            version: null,
            actions: [],
          },
          0,
        );
        return (
          <Badge key={appReferenceKey(reference)} variant="secondary">
            <AppIcon name={app.name} icon={app.icon} className="size-4 rounded-sm" />
            <span className="max-w-48 truncate">@{reference.name}</span>
            {onRemove && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${reference.name} reference`}
                onClick={() => onRemove(reference)}
              >
                <XIcon />
              </Button>
            )}
          </Badge>
        );
      })}
    </div>
  );
}
