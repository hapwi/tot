import { ArrowUpRightIcon, ChevronDownIcon, FolderGit2Icon, GitPullRequestIcon } from 'lucide-react'

import { relativeTime, safeHref, type Overview as OverviewData } from '@/lib/api'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { ProviderIcon } from '@/components/provider-icon'

export type OverviewProps = {
  data: OverviewData | null
  loading: boolean
  error: string | null
  auto: boolean
}

export function Overview({ data, loading, error, auto }: OverviewProps) {
  return (
    <div data-overview-scroll tabIndex={0} aria-label="Workspace overview" aria-busy={loading}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <div className="flex min-w-0 flex-col gap-5">
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">
          {auto ? 'Shown after 15 minutes away. ' : ''}
          {data ? `Read from T3 ${relativeTime(data.checkedAt)}.` : loading ? 'Reading projects and threads from T3…' : 'Overview data is unavailable. Refresh to try again.'}
        </p>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!data && loading && (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-20 w-full rounded-2xl" />
            <Skeleton className="h-14 w-full rounded-xl" />
            <Skeleton className="h-14 w-full rounded-xl" />
          </div>
        )}

        {data && (
          <>
            <dl className="grid grid-cols-3 divide-x rounded-2xl border bg-card">
              {[
                [data.running, 'Threads active'],
                [data.waiting, 'Waiting for input'],
                [data.projects.filter((p) => (p.changes ?? 0) > 0).length, 'Projects with local changes'],
              ].map(([value, label]) => (
                <div key={label} className="flex flex-col gap-0.5 min-w-0 px-2.5 py-3.5">
                  <dt className="order-2 text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>

            <section className="flex flex-col gap-3" aria-labelledby="overview-projects">
              <h2 id="overview-projects" className="text-sm font-medium text-muted-foreground">
                Projects
              </h2>
              <ItemGroup className="gap-2">
                {data.projects.map((project) => (
                  <Collapsible key={project.id} className="rounded-xl border bg-card">
                    <CollapsibleTrigger asChild>
                      <Item asChild className="group/project w-full flex-nowrap rounded-xl text-left">
                        <button type="button">
                          <ItemMedia variant="icon">
                            <FolderGit2Icon />
                          </ItemMedia>
                          <ItemContent className="min-w-0">
                            <ItemTitle className="max-w-full [overflow-wrap:anywhere] whitespace-normal line-clamp-none">{project.title}</ItemTitle>
                            <ItemDescription>
                              {project.error ? 'T3 data unavailable' : `${project.running} active, ${project.waiting} waiting`}
                              {', '}
                              {project.changes == null ? 'changes unknown' : project.changes ? `${project.changes} changed files` : 'clean root'}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions className="shrink-0">
                            {project.prs.length > 0 && (
                              <Badge variant="secondary">
                                <GitPullRequestIcon data-icon="inline-start" />
                                {project.prs.length}<span className="sr-only"> saved PR {project.prs.length === 1 ? 'link' : 'links'}</span>
                              </Badge>
                            )}
                            <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-[state=open]/project:rotate-180" />
                          </ItemActions>
                        </button>
                      </Item>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="flex flex-col gap-3 border-t px-4 py-3 text-sm">
                      {(project.error || project.gitError) && <p className="text-destructive">{project.error ?? project.gitError}</p>}
                      <code className="font-mono text-xs break-all text-muted-foreground">{project.workspaceRoot}</code>
                      {project.prs.length > 0 && (
                        <div className="flex flex-col gap-2">
                          <p className="text-xs text-muted-foreground">Saved PR links. Open or merged status has not been verified.</p>
                          <div className="flex flex-wrap gap-2">
                            {project.prs.map((pr) => (
                              <Button key={pr.url} asChild variant="outline" size="xs">
                                <a href={safeHref(pr.url)} target="_blank" rel="noopener noreferrer">
                                  PR {pr.number ? `#${pr.number}` : ''}
                                  <ArrowUpRightIcon data-icon="inline-end" />
                                </a>
                              </Button>
                            ))}
                          </div>
                        </div>
                      )}
                      {project.threads.length ? (
                        <ul className="flex flex-col gap-1">
                          {project.threads.map((thread) => (
                            <li key={thread.id} className="flex min-w-0 items-center justify-between gap-3">
                              <span className="flex min-w-0 items-center gap-2">
                                {thread.driverKind && <ProviderIcon driverKind={thread.driverKind} label={thread.driverKind} />}
                                <span className="truncate">{thread.title}</span>
                              </span>
                              <Badge variant={thread.status === 'running' ? 'default' : 'outline'}>{thread.status}</Badge>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-muted-foreground">No active T3 threads.</p>
                      )}
                    </CollapsibleContent>
                  </Collapsible>
                ))}
              </ItemGroup>
            </section>

            <p className="text-xs leading-relaxed text-muted-foreground">{data.limits} This view reads metadata without starting a model turn.</p>
          </>
        )}
      </div>
    </div>
  )
}
