import { useId, type CSSProperties } from "react";

import { cn } from "@/lib/utils";
import { providerIcons } from "@/lib/provider-icons";

type ProviderIconProps = {
  driverKind?: string | null;
  /** Accessible name; omit when adjacent text already names the provider. */
  label?: string;
  className?: string;
};

// Official marks have different path bounds and visual mass. Each is re-centered on its measured
// path bounds (getBBox) and given one optical size, so every mark shares the same box and baseline
// without stretching, cropping or recoloring. `fill` is the share of the box the longer side spans.
const optical: Record<string, { x: number; y: number; w: number; h: number; fill: number }> = {
  codex: { x: 105.31, y: 105.31, w: 400.39, h: 400.39, fill: 0.9 },
  claudeAgent: { x: 0, y: 0, w: 256, h: 256.19, fill: 0.92 },
  grok: { x: 0, y: 0.43, w: 24, h: 23.14, fill: 1 },
  cursor: { x: 0, y: 0, w: 466.74, h: 532.1, fill: 0.88 },
  opencode: { x: 0, y: 0, w: 32, h: 40, fill: 0.84 },
  pi: { x: 165.29, y: 165.29, w: 469.43, h: 469.43, fill: 0.8 },
  muse: { x: 0, y: 0, w: 287.56, h: 191, fill: 1 },
};

function opticalViewBox(driverKind: string, fallback: string) {
  const box = optical[driverKind];
  if (!box) return fallback;
  const side = Math.max(box.w, box.h) / box.fill;
  return `${box.x + box.w / 2 - side / 2} ${box.y + box.h / 2 - side / 2} ${side} ${side}`;
}

// Renders T3's mark for a provider driver, or a neutral initial when T3 ships none.
export function ProviderIcon({ driverKind, label, className }: ProviderIconProps) {
  const gradientId = useId();
  const icon = driverKind ? providerIcons[driverKind] : undefined;
  const a11y = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const };

  if (!icon) {
    return (
      <span
        {...a11y}
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[0.6rem] leading-none font-semibold text-muted-foreground uppercase ring-1 ring-border/60",
          className,
        )}
      >
        {(driverKind ?? "?").slice(0, 1)}
      </span>
    );
  }

  return (
    <svg
      {...a11y}
      viewBox={opticalViewBox(driverKind!, icon.viewBox)}
      className={cn("size-4 shrink-0 fill-(--icon-light) dark:fill-(--icon-dark)", className)}
      style={{ "--icon-light": icon.fill.light, "--icon-dark": icon.fill.dark } as CSSProperties}
    >
      {icon.image && <image href={icon.image} width="100%" height="100%" />}
      {icon.paths.some((path) => path.gradient) && (
        <defs>
          {icon.paths.map((path, index) =>
            path.gradient ? (
              <linearGradient
                key={index}
                id={`${gradientId}-${index}`}
                {...path.gradient}
                gradientUnits="userSpaceOnUse"
              >
                {path.gradient.stops.map((stop) => (
                  <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
                ))}
              </linearGradient>
            ) : null,
          )}
        </defs>
      )}
      {icon.paths.map((path, index) => (
        <path
          key={index}
          d={path.d}
          fillRule={path.fillRule}
          fill={path.gradient ? `url(#${gradientId}-${index})` : undefined}
          className={path.fill ? "fill-(--path-light) dark:fill-(--path-dark)" : undefined}
          style={
            path.fill
              ? ({
                  "--path-light": path.fill.light,
                  "--path-dark": path.fill.dark,
                } as CSSProperties)
              : undefined
          }
        />
      ))}
    </svg>
  );
}
