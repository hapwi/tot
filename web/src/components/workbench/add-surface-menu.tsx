import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  FolderIcon,
  GlobeIcon,
  PlusIcon,
} from "@/components/icons";

import type { Project } from "@/lib/api";
import { isDirectAdd, runDirect, surfaces, workAreaEntryVisible, mobileWorkbenchQuery, type AddContext, type AddKey } from "@/lib/workbench";
import { isScratch } from "@/lib/scratch-project";
import { useDiscoveryProjects } from "@/state/selectors";
import { useUiState } from "@/state/ui-store";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ProjectFavicon } from "@/components/agent-task";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** What the add flow needs from the shell. Everything else it reads from the store. */
export type AddAction = {
  key: AddKey;
  label: string;
  hint: string;
  icon: ReactNode;
  shortcut: string;
  reason: string | null;
};
export type AddOption = {
  id: string;
  label: string;
  detail?: string;
  icon?: ReactNode;
  run: () => void;
};

const projectLabel = (project: Project) => (isScratch(project) ? "Workspace" : project.title);

/** The add actions, each with the reason it is unavailable. An unavailable action stays visible. */
export function useAddActions(context: AddContext): AddAction[] {
  const projects = useDiscoveryProjects();
  const mobile = useMediaQuery(mobileWorkbenchQuery);
  const projectless =
    context.filesReason ?? (projects.length ? null : "No projects are authorized yet.");
  const actions: AddAction[] = [
    {
      key: "project",
      label: "Project",
      hint: "Files, changes and changelog",
      icon: <FolderIcon />,
      shortcut: "P",
      reason: projectless,
    },
    {
      key: "browser",
      label: "Browser",
      hint: "Open a page beside the chat",
      icon: <GlobeIcon />,
      shortcut: "B",
      reason: context.desktop ? null : "Only in the Tot desktop app.",
    },
    {
      key: "routines",
      label: "Routines",
      hint: "Tot’s scheduled work",
      icon: <CalendarClockIcon />,
      shortcut: "R",
      reason: null,
    },
  ];
  return actions.filter(action => workAreaEntryVisible(action.key, mobile));
}

/** A short list is quicker to scan than to search, so search appears only for longer lists. */
export const needsSearch = (count: number) => count > 10;

/** What each action asks the person to choose, shared by the tab menu and the launcher. */
export function pickerCopy(key: AddKey) {
  switch (key) {
    case "browser":
      return {
        title: "Open a browser for…",
        placeholder: "Search projects…",
        empty: "No project matches.",
      };
    case "project":
      return {
        title: "Open which project?",
        placeholder: "Search projects…",
        empty: "No project matches.",
      };
    default:
      return { title: "Choose", placeholder: "Search…", empty: "Nothing matches." };
  }
}

/** The choices behind an action that needs one (a project), or null when it opens at once. */
export function useAddOptions(key: AddKey, context: AddContext): AddOption[] | null {
  const projects = useDiscoveryProjects();
  /** A project's workspace carries over only when that same project is selected. */
  const projectOptions = (open: (project: Project, workspace: AddContext["workspace"]) => void) =>
    projects.map((project) => {
      const current = project.id === context.projectId;
      return {
        id: project.id,
        label: projectLabel(project),
        icon: <ProjectFavicon project={project} className="size-4" />,
        run: () => open(project, current ? context.workspace : undefined),
      };
    });
  switch (key) {
    case "browser":
      return null;
    case "project":
      return projectOptions((project, workspace) =>
        context.open(surfaces.project(project.id, "files", "", null, workspace)),
      );
    default:
      return null;
  }
}

function SubItems({
  action,
  context,
  onPicked,
}: {
  action: AddAction;
  context: AddContext;
  onPicked: () => void;
}) {
  const options = useAddOptions(action.key, context) ?? [];
  const copy = pickerCopy(action.key);
  return (
    <DropdownMenuPortal>
      <DropdownMenuSubContent
        data-tot-workbench-menu=""
        collisionPadding={8}
        className="w-80 min-w-0 max-w-[calc(100vw-1rem)] max-h-(--radix-dropdown-menu-content-available-height)"
      >
        <Command className="h-auto min-h-0 max-h-[calc(var(--radix-dropdown-menu-content-available-height)-0.5rem)]">
          {needsSearch(options.length) && (
            <CommandInput placeholder={copy.placeholder} aria-label={copy.title} />
          )}
          <CommandList className="min-h-0 overscroll-contain">
            <CommandEmpty>{copy.empty}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.id}
                  value={`${option.label} ${option.detail ?? ""}`}
                  onSelect={() => {
                    option.run();
                    onPicked();
                  }}
                  className="gap-2"
                >
                  {option.icon}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.detail && (
                    <span className="shrink-0 text-xs text-muted-foreground">{option.detail}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DropdownMenuSubContent>
    </DropdownMenuPortal>
  );
}

const withReason = (action: AddAction) => (
  <span className="flex min-w-0 flex-col whitespace-normal [overflow-wrap:anywhere]">
    <span>{action.label}</span>
    {action.reason && (
      <span className="text-xs font-normal text-muted-foreground">{action.reason}</span>
    )}
  </span>
);

/** Phones use one pane: a cascading submenu cannot fit beside the action menu. */
function MobileAddPicker({
  context,
  actions,
  onPicked,
  onCloseAutoFocus,
}: {
  context: AddContext;
  actions: AddAction[];
  onPicked: (key?: AddKey) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [picking, setPicking] = useState<AddKey | null>(null);
  const [query, setQuery] = useState("");
  const chosen = actions.find((action) => action.key === picking);
  const options = useAddOptions(picking ?? "routines", context) ?? [];
  const copy = pickerCopy(picking ?? "routines");
  const back = () => {
    setPicking(null);
    setQuery("");
  };
  return (
    <PopoverContent
      data-tot-workbench-menu=""
      align="end"
      onCloseAutoFocus={onCloseAutoFocus}
      collisionPadding={8}
      aria-label={chosen ? `Choose ${chosen.label.toLowerCase()}` : "Add to work area"}
      className="tot-add-picker gap-1 overflow-hidden p-1"
      onEscapeKeyDown={(event) => {
        if (chosen) {
          event.preventDefault();
          back();
        }
      }}
    >
      {chosen && (
        <div className="flex shrink-0 items-center gap-2 px-1">
          <Button variant="ghost" size="sm" onClick={back} aria-label="Back to all actions">
            <ArrowLeftIcon data-icon="inline-start" />
            Back
          </Button>
        </div>
      )}
      <Command className="h-auto min-h-0" loop>
        {needsSearch(chosen ? options.length : actions.length) && (
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={chosen ? copy.placeholder : "Find an action…"}
            className="text-base"
          />
        )}
        <CommandList className="min-h-0 max-h-none flex-1 overscroll-contain">
          <CommandEmpty>{chosen ? copy.empty : "No action matches."}</CommandEmpty>
          <CommandGroup>
            {chosen
              ? options.map((option) => (
                  <CommandItem
                    key={option.id}
                    value={`${option.label} ${option.detail ?? ""}`}
                    onSelect={() => {
                      option.run();
                      onPicked();
                    }}
                    className="min-h-11 items-center gap-2 [&>svg:last-child]:hidden"
                  >
                    {option.icon}
                    <span className="flex min-w-0 flex-1 flex-col whitespace-normal [overflow-wrap:anywhere]">
                      <span>{option.label}</span>
                      {option.detail && (
                        <span className="text-xs text-muted-foreground">{option.detail}</span>
                      )}
                    </span>
                  </CommandItem>
                ))
              : actions.map((action) => (
                  <CommandItem
                    key={action.key}
                    value={action.label}
                    disabled={Boolean(action.reason)}
                    onSelect={() => {
                      if (isDirectAdd(action.key)) {
                        runDirect(action.key, context);
                        onPicked(action.key);
                      } else {
                        setPicking(action.key);
                        setQuery("");
                      }
                    }}
                    className="min-h-11 gap-2 [&>svg:last-child]:hidden"
                  >
                    {action.icon}
                    {withReason(action)}
                    {!action.reason && !isDirectAdd(action.key) && (
                      <span className="ml-auto">
                        <ChevronRightIcon />
                      </span>
                    )}
                  </CommandItem>
                ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  );
}

/** The "+" at the end of the tab strip. */
export function AddSurfaceMenu({ context }: { context: AddContext }) {
  const [open, setOpen] = useState(false);
  const mobile = useMediaQuery("(max-width: 767px)");
  const actions = useAddActions(context);
  const request = useUiState((state) => state.addMenuRequest);
  const handled = useRef(request);
  const focusBrowser = useRef(false);
  const restoreTriggerFocus = useRef(true);
  useEffect(() => {
    if (!open) return;
    const pointer = () => { restoreTriggerFocus.current = false; };
    const keyboard = () => { restoreTriggerFocus.current = true; };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", keyboard, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, [open]);
  const onCloseAutoFocus = (event: Event) => {
    if (!focusBrowser.current) {
      if (!restoreTriggerFocus.current) event.preventDefault();
      return;
    }
    focusBrowser.current = false;
    event.preventDefault();
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLInputElement>(
          '#workbench-surface input[aria-label="Search or enter address"]',
        )
        ?.focus(),
    );
  };
  useEffect(() => {
    if (request === handled.current) return;
    handled.current = request;
    restoreTriggerFocus.current = true;
    setOpen(true);
  }, [request]);
  if (mobile)
    return (
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            variant="floating"
            size="floating"
            className="shrink-0"
            aria-label="Add to work area"
            aria-keyshortcuts="Control+Shift+T Meta+Shift+T"
            onPointerDown={() => { restoreTriggerFocus.current = false; }}
            onKeyDown={() => { restoreTriggerFocus.current = true; }}
          >
            <PlusIcon />
          </Button>
        </PopoverTrigger>
        {open && (
          <MobileAddPicker
            context={context}
            actions={actions}
            onPicked={(key) => {
              focusBrowser.current = key === "browser";
              setOpen(false);
            }}
            onCloseAutoFocus={onCloseAutoFocus}
          />
        )}
      </Popover>
    );
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="floating"
              size="floating"
              className="shrink-0"
              aria-label="Add to work area"
              aria-keyshortcuts="Control+Shift+T Meta+Shift+T"
              onPointerDown={() => { restoreTriggerFocus.current = false; }}
              onKeyDown={() => { restoreTriggerFocus.current = true; }}
            >
              <PlusIcon />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Add to work area</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        data-tot-workbench-menu=""
        onCloseAutoFocus={onCloseAutoFocus}
        align="start"
        collisionPadding={8}
        className="w-60 min-w-0 max-w-[calc(100vw-1rem)]"
      >
        <DropdownMenuGroup>
          {actions.map((action) => {
            const direct = isDirectAdd(action.key);
            const separated = action.key === "routines";
            return (
              <Fragment key={action.key}>
                {separated && <DropdownMenuSeparator />}
                {direct ? (
                  <DropdownMenuItem
                    disabled={Boolean(action.reason)}
                    onSelect={() => {
                      focusBrowser.current = action.key === "browser";
                      runDirect(action.key, context);
                    }}
                    className="gap-2"
                  >
                    {action.icon}
                    {withReason(action)}
                  </DropdownMenuItem>
                ) : action.reason ? (
                  <DropdownMenuItem disabled className="gap-2">
                    {action.icon}
                    {withReason(action)}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="gap-2">
                      {action.icon}
                      {action.label}…
                    </DropdownMenuSubTrigger>
                    <SubItems action={action} context={context} onPicked={() => setOpen(false)} />
                  </DropdownMenuSub>
                )}
              </Fragment>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
