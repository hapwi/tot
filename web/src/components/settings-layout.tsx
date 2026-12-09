import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Settings share one structure on every page: a page header owned by the dialog, then titled
 * groups of rows on a raised card. Pages never draw their own headings or loose card styles.
 */
export function SettingsSection({
  title,
  description,
  action,
  children,
  className,
  bare = false,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Content that brings its own layout (grids, lists of cards) skips the shared card. */
  bare?: boolean;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-2", className)}>
      {(title || action) && (
        <SettingsSectionHeader title={title} description={description} action={action} />
      )}
      {bare ? children : <SettingsCard>{children}</SettingsCard>}
    </section>
  );
}

/** A section's title line, for lists that lay out their own items under it. */
export function SettingsSectionHeader({
  title,
  description,
  action,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title && <h3 className="truncate text-ui font-semibold text-foreground">{title}</h3>}
        {description && (
          <p className="max-w-[68ch] text-xs leading-relaxed text-pretty text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
    </div>
  );
}

/** The raised surface settings rows sit on; rows inside are separated by hairlines. */
export function SettingsCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "tot-settings-card overflow-hidden rounded-xl bg-card [&>*+*]:border-t [&>*+*]:border-border/60",
        className,
      )}
    >
      {children}
    </div>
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
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-[min(100%,8rem)] flex-1 flex-col gap-0.5">
          <div className="text-ui font-medium text-foreground">{title}</div>
          {description && (
            <div className="max-w-[68ch] text-xs leading-relaxed text-pretty break-words text-muted-foreground">
              {description}
            </div>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </div>
  );
}

/** A quiet placeholder for pages or sections that have nothing to list yet. */
export function SettingsEmpty({
  icon,
  title,
  description,
  children,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-4 rounded-xl border border-dashed border-border px-6 py-8 text-center",
        className,
      )}
    >
      {icon && (
        <span className="flex size-10 items-center justify-center rounded-lg text-muted-foreground [&_svg]:size-5">
          {icon}
        </span>
      )}
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm font-medium">{title}</p>
        {description && (
          <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </div>
  );
}
