import { useEffect, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CameraIcon,
  CheckIcon,
  CopyIcon,
  PaperclipIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useWorkbenchShortcut,
  workbenchShortcutAria,
  workbenchShortcutLabel,
} from "@/hooks/use-workbench-shortcut";
import { useSurfaceActive } from "./surface-active";

export function BrowserScreenshotMenu({
  capture,
  onAttach,
  disabled,
}: {
  capture: () => Promise<File>;
  onAttach: (file: File) => void;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const capturing = useRef(false);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copied = copiedAt !== null;
  const [error, setError] = useState("");
  const canCopy = typeof ClipboardItem !== "undefined" && Boolean(navigator.clipboard?.write);

  useEffect(() => {
    if (copiedAt === null) return;
    const timeout = setTimeout(() => setCopiedAt(null), 1200);
    return () => clearTimeout(timeout);
  }, [copiedAt]);

  const takeScreenshot = async (destination: "composer" | "clipboard") => {
    if (disabled || capturing.current) return;
    capturing.current = true;
    setBusy(true);
    setCopiedAt(null);
    setError("");
    try {
      if (destination === "clipboard") {
        // Start the clipboard write inside the selection gesture. The capture can finish later.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": capture() })]);
        setCopiedAt(performance.now());
      } else {
        onAttach(await capture());
      }
    } catch (reason) {
      const fallback =
        destination === "clipboard"
          ? "Couldn't copy the screenshot."
          : "Couldn't capture the screenshot.";
      setError(reason instanceof Error && reason.message ? reason.message : fallback);
    } finally {
      capturing.current = false;
      setBusy(false);
    }
  };
  const active = useSurfaceActive();
  useWorkbenchShortcut("attach-browser-screenshot", active && !disabled, () =>
    void takeScreenshot("composer"),
  );

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Screenshot options"
            title={error || (copied ? "Screenshot copied" : "Screenshot options")}
            disabled={disabled || busy}
            data-tot-browser-menu-trigger
            className="aria-expanded:focus-visible:border-transparent aria-expanded:focus-visible:ring-0"
          >
            {error ? (
              <AlertCircleIcon className="text-destructive" />
            ) : copied ? (
              <CheckIcon />
            ) : (
              <CameraIcon />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="tot-browser-menu min-w-44 outline-hidden">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onSelect={() => void takeScreenshot("composer")}
              aria-keyshortcuts={workbenchShortcutAria("attach-browser-screenshot")}
            >
              <PaperclipIcon />
              Attach to composer
              <span aria-hidden className="ml-auto text-xs text-muted-foreground">
                {workbenchShortcutLabel("attach-browser-screenshot")}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canCopy}
              onSelect={() => void takeScreenshot("clipboard")}
              title={canCopy ? undefined : "This browser can't write images to the clipboard."}
            >
              <CopyIcon />
              Copy image
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span role="status" className="sr-only">
        {copied ? "Screenshot copied" : error}
      </span>
    </>
  );
}
