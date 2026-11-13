// Adapted from T3 Code BrowserDeviceToolbar (MIT, desktop/T3-LICENSE.txt).
import { useRef, useState } from "react";
import { Link2Icon, Unlink2Icon, RotateCwIcon, XIcon } from "@/components/icons";
import {
  DEVICE_PRESETS,
  MIN_VIEWPORT,
  MAX_VIEWPORT,
  validViewport,
  type BrowserViewport,
} from "../../../../desktop/browser-viewport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
} from "@/components/ui/select";

export function DeviceToolbar({
  viewport,
  disabled = false,
  onChange,
  locked: externalLocked,
  onLockChange,
}: {
  viewport: BrowserViewport;
  disabled?: boolean;
  onChange: (viewport: BrowserViewport | null) => Promise<void>;
  locked?: boolean;
  onLockChange?: (locked: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<{ width: string; height: string } | null>(null);
  const [localLocked, setLocked] = useState(false);
  const locked = externalLocked ?? localLocked;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = draft ?? { width: String(viewport.width), height: String(viewport.height) };
  const width = Number(current.width),
    height = Number(current.height);
  const apply = async (next: BrowserViewport | null) => {
    if (pending || disabled) return;
    if (next && !validViewport(next.width, next.height)) {
      setError("Use 240–3840 pixels per side and at most 8,294,400 total pixels.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onChange(next);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The viewport could not be changed.");
    } finally {
      setPending(false);
    }
  };
  const commit = () => {
    if (draft) void apply({ width, height });
  };
  const dimension = (axis: "width" | "height", value: string) => {
    const next = { ...current, [axis]: value };
    if (locked && Number.isFinite(Number(value)) && Number(value) > 0) {
      if (axis === "width")
        next.height = String(Math.round((Number(value) * viewport.height) / viewport.width));
      else next.width = String(Math.round((Number(value) * viewport.width) / viewport.height));
    }
    setDraft(next);
    setError(null);
  };
  return (
    <div className="shrink-0 border-b border-border/70 bg-muted/20">
      <div
        ref={root}
        role="toolbar"
        aria-label="Browser device toolbar"
        className="flex min-h-9 items-center gap-1.5 overflow-x-auto px-2 py-1 [&_svg]:size-3.5"
        onBlur={(event) => {
          const target = event.relatedTarget;
          if (target instanceof Node && root.current?.contains(target)) return;
          if (target instanceof HTMLElement && target.closest('[data-slot="select-content"]'))
            return;
          commit();
        }}
      >
        <span className="hidden text-ui-xs text-muted-foreground sm:block">Dimensions</span>
        <Select
          value={viewport.presetId ?? "responsive"}
          disabled={disabled || pending}
          onValueChange={(value) => {
            const preset = DEVICE_PRESETS.find((entry) => entry.id === value);
            void apply(
              preset
                ? { width: preset.width, height: preset.height, presetId: preset.id }
                : { width: viewport.width, height: viewport.height },
            );
          }}
        >
          <SelectTrigger size="sm" className="w-36 shrink-0 text-ui-xs" aria-label="Device preset">
            <SelectValue>
              {DEVICE_PRESETS.find((preset) => preset.id === viewport.presetId)?.label ??
                "Responsive"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" position="popper" className="min-w-64">
            <SelectGroup>
              <SelectItem value="responsive">Responsive</SelectItem>
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Standard</SelectLabel>
              {DEVICE_PRESETS.map((preset) => (
                <SelectItem key={preset.id} value={preset.id}>
                  <span className="flex w-full items-center justify-between gap-5">
                    <span>{preset.label}</span>
                    <span className="text-ui-xs tabular-nums text-muted-foreground">
                      {preset.width} × {preset.height}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {(["width", "height"] as const).map((axis, index) => (
          <div key={axis} className="flex shrink-0 items-center gap-1.5">
            {index > 0 && (
              <span aria-hidden className="text-muted-foreground">
                ×
              </span>
            )}
            <Input
              aria-label={`Viewport ${axis}`}
              type="number"
              inputMode="numeric"
              min={MIN_VIEWPORT}
              max={MAX_VIEWPORT}
              className="h-7 w-[4.5rem] text-center text-ui-xs tabular-nums"
              value={current[axis]}
              disabled={disabled || pending}
              aria-invalid={!!error}
              onChange={(event) => dimension(axis, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                }
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setDraft(null);
                  setError(null);
                }
              }}
            />
          </div>
        ))}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Lock aspect ratio"
          title="Lock aspect ratio"
          aria-pressed={locked}
          disabled={disabled || pending}
          onClick={() => (onLockChange ? onLockChange(!locked) : setLocked(!locked))}
        >
          {locked ? <Link2Icon /> : <Unlink2Icon />}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Rotate viewport"
          title="Rotate viewport"
          disabled={disabled || pending}
          onClick={() => void apply({ ...viewport, width: height, height: width })}
        >
          <RotateCwIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-auto"
          aria-label="Hide device toolbar"
          title="Hide device toolbar"
          disabled={disabled || pending}
          onClick={() => void apply(null)}
        >
          <XIcon />
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
