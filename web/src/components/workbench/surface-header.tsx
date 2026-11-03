import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The one header every work-area surface shares: icon, title, optional subtitle and an actions slot. */
export function SurfaceHeader({
  icon,
  title,
  subtitle,
  titleId,
  actions,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  titleId?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex h-11 shrink-0 items-center gap-2.5 border-b border-border/60 bg-muted/40 px-4",
        className,
      )}
    >
      {icon && (
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center [&_svg:not([class*='size-'])]:size-4"
        >
          {icon}
        </span>
      )}
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h2 id={titleId} className="truncate text-ui font-medium">
          {title}
        </h2>
        {subtitle && (
          <p className="min-w-0 truncate text-ui-xs text-muted-foreground">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

/** The slim row under a header: back, a breadcrumb or picker, and trailing actions. */
export function SurfaceToolbar({
  children,
  label,
  className,
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cn(
        "flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2 text-ui",
        className,
      )}
    >
      {children}
    </div>
  );
}
