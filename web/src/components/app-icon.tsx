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
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted/70 ring-1 ring-border/60 ring-inset",
        className,
      )}
    >
      {/* A vendored brand mark beats a site icon; a site icon that fails falls back to the monogram. */}
      {!brand && source && failed !== source ? (
        <img
          src={source}
          alt=""
          className="size-7 object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(source)}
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
