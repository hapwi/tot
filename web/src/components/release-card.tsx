import { CheckIcon, ExternalLinkIcon, PackageCheckIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { safeHref, type ReleaseEvent } from '@/lib/api'

const shippedTime = (value: string) => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const repositoryLabel = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
const versionLabel = (version: string) => /^v\d/i.test(version) ? version : `v${version}`

/** Only a durable backend receipt reaches here; planned, pending or failed releases are never presented as shipped. */
export function isShippedRelease(release: ReleaseEvent) {
  return release.status === 'shipped' && Number.isFinite(Date.parse(release.shippedAt)) && Boolean(release.version && release.commit)
}

function ReleaseLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const safe = safeHref(href)
  if (!safe) return <span className="min-w-0 truncate">{children}</span>
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" aria-label={label}
      className="inline-flex min-h-7 min-w-0 items-center gap-1 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
      <span className="min-w-0 truncate">{children}</span>
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
    </a>
  )
}

function ReleaseList({ title, items, icon }: { title: string; items: string[]; icon?: boolean }) {
  if (!items.length) return null
  return (
    <section className="min-w-0">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <ul className="mt-1.5 flex flex-col gap-1 text-[0.8125rem] leading-5">
        {items.map((item, index) => (
          <li key={index} className="flex min-w-0 gap-2">
            {icon
              ? <CheckIcon aria-hidden className="mt-[0.1875rem] size-3.5 shrink-0 text-primary" />
              : <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" />}
            <span className="min-w-0 break-words">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ReleaseCard({ release }: { release: ReleaseEvent }) {
  const title = `${release.projectTitle} ${versionLabel(release.version)}`
  return (
    <article aria-label={`Release ${title}, shipped`} className="rounded-xl border bg-card px-4 py-3.5 text-card-foreground">
      <header className="flex min-w-0 items-start gap-3">
        <PackageCheckIcon aria-hidden className="mt-0.5 size-[1.125rem] shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="text-[0.9375rem] font-semibold tracking-tight">{title}</h3>
            <span className="text-xs font-medium text-primary">Shipped</span>
            <time dateTime={release.shippedAt} className="text-xs text-muted-foreground tabular-nums">{shippedTime(release.shippedAt)}</time>
          </div>
          {release.summary && <p className="mt-1 text-sm leading-relaxed text-foreground/85">{release.summary}</p>}
        </div>
      </header>
      {(release.changes.length > 0 || release.checks.length > 0) && (
        <div className="mt-3 grid gap-x-6 gap-y-3 pl-[1.875rem] sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <ReleaseList title="Changes" items={release.changes} />
          <ReleaseList title="Checks" items={release.checks} icon />
        </div>
      )}
      <footer className="mt-3 flex min-w-0 flex-wrap items-center gap-x-4 pl-[1.875rem] text-xs">
        <ReleaseLink href={release.repositoryUrl} label={`Open repository ${repositoryLabel(release.repositoryUrl)}`}>{repositoryLabel(release.repositoryUrl)}</ReleaseLink>
        <ReleaseLink href={release.commitUrl} label={`Open commit ${release.commit}`}><span className="font-mono">{release.commit.slice(0, 7)}</span></ReleaseLink>
      </footer>
    </article>
  )
}
