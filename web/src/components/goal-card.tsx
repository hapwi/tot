import { memo, useContext } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { useDiscoveryProjects, useReleases, useStoreSelector, useWork } from '@/state/selectors'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { LocalNavigationContext } from '@/components/workbench/local-navigation'

const labels: Record<string, string> = { accepted: 'Accepted', planned: 'Planned', preparing: 'Preparing', running: 'In progress', blocked: 'Blocked', stopped: 'Stopped', done: 'Done', 'local-review': 'Local review', shipped: 'Shipped' }
function RequestedPart({ workId, request, onOpen }: { workId: string; request: string; onOpen?: (id: string) => void }) {
  const work = useWork(workId)
  const navigation = useContext(LocalNavigationContext)
  const delivered = work?.outcome?.status === 'completed' && work.outcome.completion === 'assessed_outcome'
  const worker = work?.workers?.[0]
  return <li className="flex flex-col gap-1">
    <div className="flex min-w-0 items-start gap-2"><button className="min-w-0 flex-1 text-left text-xs underline-offset-2 hover:underline focus-visible:outline-ring" onClick={() => onOpen?.(workId)}>{request}</button><span className="shrink-0 text-xs text-muted-foreground">{delivered ? 'Delivered' : work?.outcome?.status === 'blocked' ? 'Blocked' : worker?.status === 'running' ? 'Running' : worker && ['preparing', 'starting', 'queued'].includes(worker.status) ? 'Preparing' : worker ? 'Accepted' : 'Planned'}</span></div>
    {(work?.outcome?.evidence || work?.error) && <p className="text-xs text-muted-foreground">{work.outcome?.evidence || work.error}</p>}
    {work?.outcome?.dependsOn?.length ? <p className="text-xs text-muted-foreground">Depends on {work.outcome.dependsOn.join(', ')}</p> : null}
    {worker && <Button variant="ghost" size="xs" className="self-start" onClick={() => navigation?.thread(worker.threadId)}>Open existing worker chat</Button>}
  </li>
}
export const GoalCard = memo(function GoalCard({ workId, onOpen }: { workId: string; onOpen?: (id: string) => void }) {
  const goal = useStoreSelector(state => state.workById.get(workId)?.goal)
  const projects = useDiscoveryProjects()
  const releases = useReleases()
  const navigation = useContext(LocalNavigationContext)
  if (!goal) return null
  const project = projects.find(p => p.id === goal.projectId)
  const stage = goal.stage === 'shipped' && !releases.some(release => release.workId === goal.currentWorkId && release.status === 'shipped') ? 'done' : goal.stage
  return <Collapsible>
    <Item variant="outline" size="xs" aria-label={`Goal for ${project?.title ?? 'project'}`}>
      <ItemContent>
        <div className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{project?.title ?? 'Project'}</span><Badge variant="secondary">{labels[stage] ?? 'Planned'}</Badge></div>
        <ItemTitle>{goal.title}</ItemTitle>
        <ItemDescription>{goal.summary || 'Tot is tracking this request. No progress summary has been recorded yet.'}</ItemDescription>
        {goal.done[0] && <p className="mt-1 text-xs text-muted-foreground">Recorded progress · {goal.done[0].text}</p>}
        {!['done', 'shipped'].includes(stage) && <p className="mt-1 text-xs">Next · {goal.next[0] ?? 'No next action recorded yet.'}</p>}
        <div className="mt-1 flex items-center gap-1"><Button variant="ghost" size="xs" onClick={() => onOpen?.(goal.currentWorkId ?? workId)}>Open work</Button><CollapsibleTrigger asChild><Button variant="ghost" size="xs">Details<ChevronDownIcon data-icon="inline-end" /></Button></CollapsibleTrigger></div>
        <CollapsibleContent className="mt-2 flex flex-col gap-3">
          {goal.parts?.length ? <ul aria-label="Requested parts" className="flex flex-col gap-2">{goal.parts.map(part => <li key={part.id} className="flex flex-col gap-1"><div className="flex items-baseline gap-2"><button className="min-w-0 flex-1 text-left text-xs underline-offset-2 hover:underline" onClick={() => onOpen?.(part.ownerWorkId)}>{part.label}</button><span className="text-xs text-muted-foreground">{labels[part.state] ?? part.state}</span></div>{part.blocker && <p className="text-xs text-muted-foreground">{part.blocker}</p>}{part.next && <p className="text-xs">Next · {part.next}</p>}</li>)}</ul> : null}
          <ul aria-label="Requested work and corrections" className="flex flex-col gap-3">{goal.revisions.map(revision => <RequestedPart key={revision.workId} workId={revision.workId} request={revision.request} onOpen={onOpen} />)}</ul>
          {goal.done.length > 0 && <div className="flex flex-col gap-1"><p className="text-xs font-medium">Work evidence</p>{goal.done.map((item, i) => <p key={i} className="text-xs text-muted-foreground">{item.text}<button className="ml-1 underline" onClick={() => navigation?.thread(item.evidence.threadId)}>Source</button></p>)}</div>}
          {goal.next.length > 0 && <div className="flex flex-col gap-1"><p className="text-xs font-medium">Next actions Tot owns</p><ul className="flex list-inside list-disc flex-col gap-1 text-xs text-muted-foreground">{goal.next.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
          <div className="flex flex-wrap gap-1"><Button variant="ghost" size="xs" onClick={() => navigation?.activity(goal.currentWorkId ?? workId)}>Tot activity</Button>{goal.canRefine && <Button variant="ghost" size="xs" onClick={() => navigation?.refine(workId, goal.title)}>Refine goal</Button>}</div>
          <p className="text-xs text-muted-foreground">Revision {goal.version} · {goal.revisions.length} recorded {goal.revisions.length === 1 ? 'request' : 'requests'}. A finished worker turn alone does not establish delivery.</p>
        </CollapsibleContent>
      </ItemContent>
    </Item>
  </Collapsible>
})
