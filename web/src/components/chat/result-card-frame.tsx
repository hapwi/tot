import { keyedEntries } from "@/lib/keyed-entries";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { AppIcon } from "@/components/app-icon";
import { brandIcons } from "@/lib/brand-icons";
import { ChevronDownIcon } from "@/components/icons";
import type {
  ResultBrand,
  ResultField,
  ResultSource,
  TotResultCard,
} from "../../../../backend/packages/shared/src/totResultCard.ts";

export function ResultLogo({
  src,
  fallbackSrc,
  name,
  size = 10,
}: {
  src?: string;
  fallbackSrc?: string;
  name: string;
  size?: 4 | 6 | 10;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const dimensions = size === 4 ? "size-4" : size === 6 ? "size-6" : "size-10";
  const brand = name.trim().toLowerCase().replace(/\s+/g, "");
  if ((!src || failed === src) && fallbackSrc && fallbackSrc !== src)
    return <ResultLogo src={fallbackSrc} name={name} size={size} />;
  if ((!src || failed === src) && Object.hasOwn(brandIcons, brand))
    return <AppIcon icon={brand} name={name} className={dimensions} />;
  return src && failed !== src ? (
    <img
      src={src}
      alt=""
      aria-hidden
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
      className={cn("shrink-0 object-contain", dimensions)}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground",
        dimensions,
      )}
    >
      {name
        .split(/\s+/)
        .map((word) => word[0])
        .slice(0, 2)
        .join("")}
    </span>
  );
}
export function ResultFrame({
  title,
  description,
  action,
  leading,
  brand,
  source,
  date,
  details,
  wide = false,
  compact = false,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  leading?: ReactNode;
  brand?: ResultBrand;
  source: ResultSource;
  date?: string;
  wide?: boolean;
  compact?: boolean;
  details?: TotResultCard["details"];
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      data-slot="tot-result-card"
      data-result-source={source.label}
      className={cn("@container/result my-2 w-full min-w-0", wide ? "max-w-3xl" : "max-w-xl")}
    >
      <Card size={compact ? "sm" : "default"} className="tot-card ring-0">
        <CardHeader className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-[1_1_12rem] items-start gap-3">
            {leading}
            {brand && <ResultLogo src={brand.logoUrl} name={brand.name} />}
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <CardTitle className={compact ? "text-sm" : "text-base"}>{title}</CardTitle>
              {description && (
                <CardDescription className="mt-1 text-ui">{description}</CardDescription>
              )}
            </div>
          </div>
          {action && (
            <CardAction className="max-w-full [&_[data-slot=badge]]:h-auto [&_[data-slot=badge]]:min-h-5 [&_[data-slot=badge]]:max-w-full [&_[data-slot=badge]]:whitespace-normal">
              {action}
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="min-w-0 [overflow-wrap:anywhere]">
          {children}
          {details && (
            <ResultDisclosure title={details.title}>
              <ResultFields fields={details.fields} />
            </ResultDisclosure>
          )}
        </CardContent>
        {date && (
          <CardFooter className="border-border bg-transparent py-2.5">
            <time className="text-xs text-muted-foreground tabular-nums" dateTime={date}>
              {new Date(`${date}T00:00:00Z`).toLocaleDateString([], {
                month: "short",
                day: "numeric",
                year: "numeric",
                timeZone: "UTC",
              })}
            </time>
          </CardFooter>
        )}
      </Card>
    </section>
  );
}

export function ResultValueRows({
  rows,
  valueLabel,
}: {
  rows: (ResultField & { logoUrl?: string; fallbackLogoUrl?: string })[];
  valueLabel?: string;
}) {
  return (
    <dl className="divide-y divide-border">
      {keyedEntries(rows).map(({ value: row, key }) => (
        <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
          <dt className="flex min-w-0 flex-auto items-center gap-2 text-sm font-medium">
            {(row.logoUrl || row.fallbackLogoUrl) && (
              <ResultLogo src={row.logoUrl} fallbackSrc={row.fallbackLogoUrl} name={row.label} size={6} />
            )}
            <span className="min-w-0">{row.label}</span>
          </dt>
          <dd className="ml-auto min-w-0 max-w-full text-right text-sm font-medium tabular-nums">
            {valueLabel && <span className="sr-only">{valueLabel}: </span>}
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ResultFields({ fields }: { fields: (ResultField & { logoUrl?: string })[] }) {
  return (
    <dl className="divide-y divide-border">
      {keyedEntries(fields).map(({ value: field, key }) => (
        <div
          key={key}
          className="grid min-w-0 gap-x-5 gap-y-1 py-2.5 first:pt-0 last:pb-0 @md/result:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
        >
          <dt className="flex min-w-0 items-start gap-2 text-ui font-medium text-muted-foreground [overflow-wrap:anywhere]">
            {field.logoUrl && <ResultLogo src={field.logoUrl} name={field.label} size={4} />}
            <span className="min-w-0">{field.label}</span>
          </dt>
          <dd className="min-w-0 text-ui whitespace-pre-line tabular-nums [overflow-wrap:anywhere]">
            {field.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ResultDisclosure({
  title = "Details",
  children,
  defaultOpen = false,
  onOpenChange,
}: {
  title?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
      className="mt-4"
    >
      <Separator className="mb-2" />
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-result-details
          className="-mx-2 w-[calc(100%+1rem)] justify-between px-2 text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
        >
          {title}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pt-4">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ResultEmpty({ children }: { children: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{children}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}
