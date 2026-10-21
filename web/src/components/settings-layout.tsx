import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A titled card of settings rows, as in T3 Code's settings. */
export function SettingsSection({
  title,
  icon,
  action,
  children,
  className,
}: {
  title: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-2.5", className)}>
      <div className="flex min-h-7 items-center justify-between gap-4 px-1">
        <h3 className="flex min-w-0 items-center gap-2 text-sm text-foreground/70 [&_svg]:size-4 [&_svg]:shrink-0">
          {icon}
          <span className="truncate">{title}</span>
        </h3>
        {action}
      </div>
      <div className="rounded-xl border border-border/60 bg-card/40 [&>*+*]:border-t [&>*+*]:border-border/50">
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  control,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="text-sm font-medium">{title}</div>
          {description && (
            <div className="text-xs break-words text-muted-foreground">{description}</div>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </div>
  );
}
