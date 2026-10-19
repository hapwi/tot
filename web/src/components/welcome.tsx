import { isConnected } from '@/lib/api'
import { useMeta } from '@/state/selectors'
import { setupStage } from '@/lib/setup-stage'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { ChevronDownIcon } from 'lucide-react'
import { Companion } from '@/components/companion'
import { ConnectForm, IntegrationList, RefreshDiscoveryButton } from '@/components/integrations'
import { ModelPicker } from '@/components/model-picker'

type WelcomeProps = {
  name: string
  onError: (message: string) => void
  onChanged: () => void
  onSuggest: (text: string) => void
}

// The one welcome moment: connect, pick a lead model, then start talking.
// Tot works across every project T3 authorizes, so nothing here asks for a project.
export function Welcome({ name, onError, onChanged, onSuggest }: WelcomeProps) {
  const state = useMeta()
  const stage = setupStage(state)
  const projectCount = state.discovery?.projects.length ?? 0
  const expired = Boolean(state.connection && !isConnected(state))

  const copy = {
    connect: {
      title: expired ? 'Reconnect to T3 Code' : `Hi, I’m ${name}.`,
      description: expired
        ? 'T3 authorization has expired. Reconnect to pick up where we left off; your conversation is still here.'
        : 'Your head developer, working through T3 Code across all of your projects. Connect T3 to begin.',
    },
    discover: {
      title: 'Authorization saved',
      description: 'T3 discovery did not finish. Retry it without signing in again.',
    },
    model: {
      title: 'Who should lead the work?',
      description: `Choose the model that thinks for ${name}. I’ll work across ${projectCount === 1 ? 'your T3 project' : `all ${projectCount} authorized T3 projects`}. You can change this any time.`,
    },
    ready: {
      title: 'What are we working on?',
      description: 'Tell me the outcome you need, in any of your projects. I’ll plan it, run it in T3, and keep you posted.',
    },
  }[stage]

  return (
    <Empty className="mx-auto w-full max-w-xl border-0 px-4 py-10">
      <EmptyHeader className="max-w-md gap-3">
        <EmptyMedia className="mb-4">
          <Companion className="size-32 sm:size-36" shadow label={`${name}, your Tot companion`} />
        </EmptyMedia>
        <EmptyTitle className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">{copy.title}</EmptyTitle>
        <EmptyDescription className="text-[0.95rem] leading-relaxed">{copy.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-md text-left">
        {state.connectionError && stage !== 'ready' && (
          <Alert variant="destructive">
            <AlertTitle>T3 connection problem</AlertTitle>
            <AlertDescription>{state.connectionError}</AlertDescription>
          </Alert>
        )}
        {stage === 'connect' && (
          <div className="w-full rounded-2xl border bg-card p-5 shadow-xs">
            <ConnectForm state={state} onError={onError} />
          </div>
        )}
        {stage === 'discover' && (
          <div className="flex w-full flex-col gap-4 rounded-2xl border bg-card p-5 shadow-xs">
            <RefreshDiscoveryButton onError={onError} onDone={onChanged} label="Retry T3 discovery" variant="default" />
            <ConnectForm state={state} onError={onError} />
          </div>
        )}
        {stage === 'model' && (
          <div className="flex w-full flex-col gap-4 rounded-2xl border bg-card p-5 shadow-xs">
            <Field>
              <FieldLabel htmlFor="welcome-model">Lead model</FieldLabel>
              <ModelPicker id="welcome-model" onError={onError} onChanged={onChanged} size="default" className="w-full" />
              <FieldDescription>Only models T3 reports as ready are listed.</FieldDescription>
            </Field>
            <RefreshDiscoveryButton onError={onError} onDone={onChanged} variant="ghost" />
          </div>
        )}
        {stage === 'ready' && (
          <div className="flex flex-wrap justify-center gap-2">
            {[
              'Look across my projects and tell me what needs attention first.',
              'Summarize what changed recently in my projects, with evidence.',
            ].map((text) => (
              <Button key={text} variant="outline" size="sm" className="h-auto rounded-full px-3.5 py-1.5 whitespace-normal" onClick={() => onSuggest(text)}>
                {text}
              </Button>
            ))}
          </div>
        )}
        {stage !== 'ready' && (
          <Collapsible className="w-full">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="group/integrations text-muted-foreground">
                Available integrations
                <ChevronDownIcon data-icon="inline-end" className="transition-transform group-data-[state=open]/integrations:rotate-180" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <IntegrationList state={state} />
            </CollapsibleContent>
          </Collapsible>
        )}
      </EmptyContent>
    </Empty>
  )
}
