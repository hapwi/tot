import type { Project, TotState } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Markdown } from '@/components/markdown'

type ProjectSheetProps = {
  project: Project | null
  state: TotState
  name: string
  onOpenChange: (open: boolean) => void
}

// Secondary, read-only context for one project. Conversation stays workspace-wide.
export function ProjectSheet({ project, state, name, onOpenChange }: ProjectSheetProps) {
  const knowledge = project ? state.knowledge.find((k) => k.project_id === project.id) : undefined
  const work = project ? state.work.filter((w) => w.project_id === project.id) : []
  return (
    <Sheet open={Boolean(project)} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{project?.title ?? 'Project'}</SheetTitle>
          <SheetDescription className="font-mono text-xs break-all">{project?.workspaceRoot}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-4 pb-6">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">What {name} knows</h3>
            {knowledge ? (
              <Markdown text={knowledge.text} />
            ) : (
              <p className="text-sm text-muted-foreground">Nothing recorded for this project yet. Knowledge is saved as {name} works here.</p>
            )}
          </section>
          <Separator />
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Assignments</h3>
            {work.length ? (
              <ItemGroup className="gap-1">
                {work.map((w) => (
                  <Item key={w.id} size="sm" variant="outline">
                    <ItemContent>
                      <ItemTitle className="line-clamp-2 font-normal">{w.request}</ItemTitle>
                      <ItemDescription>
                        <Badge variant="outline">{w.status.replaceAll('_', ' ')}</Badge>
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            ) : (
              <Empty className="border border-dashed py-6">
                <EmptyHeader>
                  <EmptyTitle className="text-sm">No assignments here yet</EmptyTitle>
                  <EmptyDescription>Mention this project in the conversation to put {name} on it.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
