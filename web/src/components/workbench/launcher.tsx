import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeftIcon } from "lucide-react";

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
import { Button } from "@/components/ui/button";
import { useAddActions, useAddOptions, type AddAction } from "./add-surface-menu";
import { isDirectAdd, runDirect, type AddContext, type AddKey } from "@/lib/workbench";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

function OptionPicker({
  action,
  context,
  onBack,
}: {
  action: AddAction;
  context: AddContext;
  onBack: () => void;
}) {
  const options = useAddOptions(action.key, context) ?? [];
  return (
    <div
      className="mx-auto flex h-full min-h-0 w-full max-w-md flex-col gap-2 overflow-hidden px-4 py-6"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back to all actions" onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <h2 className="text-sm font-semibold">{action.label}</h2>
      </div>
      <Command className="h-auto min-h-0 max-h-[28rem] rounded-xl border">
        <CommandInput autoFocus placeholder={`Choose for ${action.label.toLowerCase()}…`} />
        <CommandList className="min-h-0 overscroll-contain">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          <CommandGroup>
            {options.map((option) => (
              <CommandItem
                key={option.id}
                value={`${option.label} ${option.detail ?? ""}`}
                onSelect={option.run}
                className="gap-2"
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
    </div>
  );
}

/** What an empty work area shows: the add actions as a grid, with one-key shortcuts. */
export function Launcher({ context }: { context: AddContext }) {
  const actions = useAddActions(context);
  const [picking, setPicking] = useState<AddKey | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const chosen = actions.find((action) => action.key === picking);

  const run = (action: AddAction) => {
    if (action.reason) return;
    if (isDirectAdd(action.key, context)) runDirect(action.key, context);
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

  if (chosen)
    return (
      <OptionPicker
        action={chosen}
        context={context}
        onBack={() => {
          setPicking(null);
          requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>("button")?.focus());
        }}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto" onKeyDown={onKeyDown}>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-4 py-8">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">Add to the work area</h2>
          <p className="text-ui text-muted-foreground">
            Open something beside the chat. Press a letter to choose.
          </p>
        </div>
        <div ref={grid} className="grid grid-cols-2 gap-2">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              disabled={Boolean(action.reason)}
              onClick={() => run(action)}
              autoFocus={action.key === actions.find((item) => !item.reason)?.key}
              className={cn(
                "flex min-h-20 flex-col items-start gap-1 rounded-xl border border-border/70 bg-card/60 p-3 text-left transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-card/60 motion-reduce:transition-none [&_svg]:size-4",
                focusRing,
              )}
            >
              <span className="flex w-full items-center gap-2 text-ui font-medium">
                {action.icon}
                <span className="flex-1">{action.label}</span>
                <Kbd>{action.shortcut}</Kbd>
              </span>
              <span className="text-xs text-muted-foreground">{action.reason ?? action.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
