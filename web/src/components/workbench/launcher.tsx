import { useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { needsSearch, pickerCopy, useAddActions, useAddOptions, type AddAction } from "./add-surface-menu";
import { isDirectAdd, runDirect, type AddContext, type AddKey } from "@/lib/workbench";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

/** The choices for one tile, anchored to it so the launcher stays in view. */
function OptionPopover({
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
    <PopoverContent
      align="start"
      collisionPadding={8}
      aria-label={copy.title}
      className="w-80 max-w-[calc(100vw-1rem)] gap-1 overflow-hidden p-1"
    >
      <h2 className="px-2 pt-1.5 text-xs font-medium text-muted-foreground">{copy.title}</h2>
      <Command
        className="h-auto min-h-0 max-h-[min(20rem,var(--radix-popover-content-available-height))]"
        loop
      >
        {needsSearch(options.length) && (
          <CommandInput
            autoFocus
            placeholder={copy.placeholder}
            aria-label={copy.title}
            className="text-base md:text-sm"
          />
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
                className="min-h-9 gap-2"
              >
                {option.icon}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 md:flex-row md:items-center md:gap-2">
                  <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere] md:truncate">
                    {option.label}
                  </span>
                  {option.detail && (
                    <span className="shrink-0 text-xs text-muted-foreground">{option.detail}</span>
                  )}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  );
}

const tileClass = cn(
  "tot-card tot-card-interactive flex min-h-20 w-full flex-col items-start gap-1 p-3 text-left hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-card motion-reduce:transition-none data-[state=open]:bg-accent [&_svg]:size-4",
  focusRing,
);

function TileFace({ action }: { action: AddAction }) {
  return (
    <>
      <span className="flex w-full items-center gap-2 text-ui font-medium">
        {action.icon}
        <span className="flex-1">{action.label}</span>
        <Kbd>{action.shortcut}</Kbd>
      </span>
      <span className="text-xs text-muted-foreground">{action.reason ?? action.hint}</span>
    </>
  );
}

/** What an empty work area shows: the add actions as a grid, with one-key shortcuts. */
export function Launcher({ context }: { context: AddContext }) {
  const actions = useAddActions(context);
  const [picking, setPicking] = useState<AddKey | null>(null);
  const firstAvailable = actions.find((item) => !item.reason)?.key;

  const run = (action: AddAction) => {
    if (action.reason) return;
    if (isDirectAdd(action.key)) runDirect(action.key, context);
    else setPicking(action.key);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented)
      return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    const action = actions.find((item) => item.shortcut.toLowerCase() === event.key.toLowerCase());
    if (action) {
      event.preventDefault();
      run(action);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto" onKeyDown={onKeyDown}>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-4 py-8">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">Add to the work area</h2>
          <p className="text-ui text-muted-foreground">
            Open something beside the chat. Press a letter to choose.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {actions.map((action) =>
            action.reason || isDirectAdd(action.key) ? (
              <button
                key={action.key}
                type="button"
                disabled={Boolean(action.reason)}
                onClick={() => run(action)}
                autoFocus={action.key === firstAvailable}
                className={tileClass}
              >
                <TileFace action={action} />
              </button>
            ) : (
              <Popover
                key={action.key}
                open={picking === action.key}
                onOpenChange={(open) => setPicking(open ? action.key : null)}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    autoFocus={action.key === firstAvailable}
                    aria-haspopup="dialog"
                    className={tileClass}
                  >
                    <TileFace action={action} />
                  </button>
                </PopoverTrigger>
                {picking === action.key && (
                  <OptionPopover
                    action={action}
                    context={context}
                    onPicked={() => setPicking(null)}
                  />
                )}
              </Popover>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
