import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { ResultField, ResultSource, TotResultCard } from "../../../../backend/packages/shared/src/totResultCard.ts";

export function ResultLogo({ src, name, size = 10 }: { src?: string; name: string; size?: 4 | 6 | 10 }) {
  const [failed, setFailed] = useState<string | null>(null);
  const dimensions = size === 4 ? "size-4" : size === 6 ? "size-6" : "size-10";
  return src && failed !== src ? <img src={src} alt="" aria-hidden loading="lazy" decoding="async"
    referrerPolicy="no-referrer" onError={() => setFailed(src)} className={cn("shrink-0 object-contain", dimensions)} />
    : <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground", dimensions)}>
      {name.split(/\s+/).map(word => word[0]).slice(0, 2).join("")}
    </span>;
}
export function ResultFrame({ title, source, checkedAt, date, details, wide = false, children }: {
  title: string; source: ResultSource; checkedAt?: string; date?: string; wide?: boolean; details?: TotResultCard["details"]; children: ReactNode;
}) {
  const when = date || checkedAt;
  return <section aria-label={title} data-slot="tot-result-card"
    className={cn("my-1 w-full overflow-hidden rounded-xl border border-border bg-card text-sm", wide ? "max-w-3xl" : "max-w-md")}>
    <div className="p-4">
      {source.logoUrl && <div className="mb-3 flex items-center gap-1.5 text-xs text-muted-foreground"><ResultLogo src={source.logoUrl} name={source.label} size={4} /><span>{source.label}</span></div>}
      {children}
      {details && <ResultDisclosure title={details.title}><ResultFields fields={details.fields} /></ResultDisclosure>}
      <span className="sr-only">Source: {source.label}</span>
      {when && <div className="mt-4 text-xs text-muted-foreground">
        <time dateTime={when} title={`Source: ${source.label}${checkedAt ? ` · ${new Date(checkedAt).toLocaleString()}` : ""}`}>
          {!date && checkedAt ? new Date(checkedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
            : new Date(`${date}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
        </time>
      </div>}
    </div>
  </section>;
}
export function ResultFields({ fields }: { fields: ResultField[] }) {
  return <dl className="flex flex-col gap-3">
    {fields.map((field, index) => <div key={index} className="flex min-w-0 items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{field.label}</dt><dd className="max-w-[65%] text-right tabular-nums [overflow-wrap:anywhere]">{field.value}</dd>
    </div>)}
  </dl>;
}

export function ResultDisclosure({ title = "Details", children, defaultOpen = false, onOpenChange }: { title?: string; children: ReactNode; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  return <details open={open} onToggle={event => { const next = event.currentTarget.open; if (next !== open) { setOpen(next); onOpenChange?.(next); } }} className="group/result-details mt-4 border-t border-border pt-3">
    <summary data-result-details className="flex cursor-pointer list-none items-center justify-between gap-3 rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
      {title}<span aria-hidden className="text-base leading-none group-open/result-details:rotate-45">+</span>
    </summary><div className="mt-4">{children}</div>
  </details>;
}
