import { useMiniChatPortals } from "@/lib/mini-chat-portals";
import * as React from "react";
import { cn } from "@/lib/utils";
import { Tooltip as TooltipPrimitive } from "radix-ui";

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  );
}

function Tooltip({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const [localOpen, setLocalOpen] = React.useState(defaultOpen);
  const visible = open ?? localOpen;
  React.useEffect(() => {
    if (!visible) return;
    const close = () => {
      setLocalOpen(false);
      onOpenChange?.(false);
    };
    const frames = [...document.querySelectorAll("iframe")];
    for (const frame of frames) frame.addEventListener("pointerenter", close);
    window.addEventListener("blur", close);
    document.addEventListener("scroll", close, true);
    document.addEventListener("pointerdown", close, true);
    return () => {
      for (const frame of frames) frame.removeEventListener("pointerenter", close);
      window.removeEventListener("blur", close);
      document.removeEventListener("scroll", close, true);
      document.removeEventListener("pointerdown", close, true);
    };
  }, [visible, onOpenChange]);
  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      {...props}
      open={visible}
      onOpenChange={(next) => {
        setLocalOpen(next);
        onOpenChange?.(next);
      }}
    />
  );
}

// Focus shows a tooltip only when the user moved there with the keyboard. Focus a dialog or menu
// hands back to its trigger after closing (by click or Escape) is not navigation.
let navigatingByKeyboard = false;
if (typeof document !== "undefined") {
  document.addEventListener(
    "keydown",
    (event) => {
      navigatingByKeyboard = ["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
        event.key,
      );
    },
    true,
  );
  document.addEventListener("pointerdown", () => (navigatingByKeyboard = false), true);
}

/** A tooltip opens on hover or keyboard navigation, never on focus that merely returns to it. */
function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      {...props}
      onFocus={(event) => {
        onFocus?.(event);
        if (!navigatingByKeyboard) event.preventDefault();
      }}
    />
  );
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const panel = useMiniChatPortals();
  return (
    <TooltipPrimitive.Portal container={panel}>
      <TooltipPrimitive.Content
        collisionBoundary={panel ?? undefined}
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "pointer-events-none z-50 inline-flex w-fit max-w-80 items-center gap-1.5 rounded-md border bg-popover px-2 py-1 text-xs leading-snug text-popover-foreground shadow-(--tot-shadow-popover)",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
