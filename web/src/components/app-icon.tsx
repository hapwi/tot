import { useState, type CSSProperties } from "react";
import { brandIcons } from "@/lib/brand-icons";
import { cn } from "@/lib/utils";

/**
 * A rounded logo tile. Apps and browsers without a vendored mark get a neutral monogram, so a row
 * never shows a broken or invented logo.
 */
export function AppIcon({
  icon,
  name,
  className,
  source,
}: {
  icon: string | null;
  name: string;
  className?: string;
  source?: string | null;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const brand = icon ? brandIcons[icon] : undefined;
  const usable = source && failed !== source ? source : null;
  // A catalog logo is a designed app tile: it fills the whole tile, the way app stores show it.
  // A small site icon (inlined favicon) sits inset, behind any vendored brand mark.
  const tile = usable?.startsWith("https:") ? usable : null;
  const favicon = !tile && !brand ? usable : null;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl",
        tile ? "bg-muted/40" : "bg-muted/70 ring-1 ring-border/60 ring-inset",
        className,
      )}
    >
      {tile ? (
        <img
          src={tile}
          alt=""
          className="size-full object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(tile)}
        />
      ) : favicon ? (
        <img
          src={favicon}
          alt=""
          className="size-[70%] object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(favicon)}
        />
      ) : brand ? (
        <svg
          viewBox="0 0 24 24"
          className="size-[55%] fill-(--brand-light) dark:fill-(--brand-dark)"
          style={{ "--brand-light": brand.light, "--brand-dark": brand.dark } as CSSProperties}
        >
          {brand.paths.map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      ) : (
        <span className="text-sm font-semibold text-muted-foreground uppercase">
          {name.trim().slice(0, 1) || "?"}
        </span>
      )}
    </span>
  );
}
