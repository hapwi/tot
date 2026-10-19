import { useEffect, useRef, useState } from 'react'
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react'

import { post, relativeTime, type HapstackInfo, type Preferences, type Theme } from '@/lib/api'
import { useHasActiveWork, useMeta } from '@/state/selectors'
import type { Meta } from '@/state/tot-store'
import { appearances, colors, companionArt, companionColors } from '@/lib/companion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Companion } from '@/components/companion'
import { ConnectForm, IntegrationList, RefreshDiscoveryButton } from '@/components/integrations'
import { ModelPicker } from '@/components/model-picker'
import { usePreferences } from '@/components/preferences'

export type SettingsTab = 'tot' | 'instructions' | 'model' | 'connection'

const themes: { value: Theme; label: string; icon: typeof SunIcon }[] = [
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
  { value: 'system', label: 'System', icon: MonitorIcon },
]

type SettingsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
  onError: (message: string) => void
  refresh: () => Promise<void>
}

export function SettingsDialog({ open, onOpenChange, tab, onTabChange, onError, refresh }: SettingsDialogProps) {
  const state = useMeta()
  const activeWork = useHasActiveWork()
  const { saved, setPreview } = usePreferences()
  // The draft is captured when the dialog opens, so later saved-state refreshes
  // never overwrite choices the user has not saved yet.
  const [draft, setDraft] = useState<Preferences>(saved)
  const [saving, setSaving] = useState(false)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) setDraft(saved)
    if (!open && wasOpen.current) setPreview(null)
    wasOpen.current = open
  }, [open, saved, setPreview])

  function change(next: Partial<Preferences>) {
    const value = { ...draft, ...next }
    setDraft(value)
    setPreview(value)
  }


  const appearanceKeys = ['hapstack', 'appearance', 'color', 'nickname', 'motion', 'theme'] as const
  const dirty = appearanceKeys.some(key => draft[key] !== saved[key])
  const nameValid = draft.nickname.trim().length > 0 && draft.nickname.length <= 32

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!nameValid) return
    setSaving(true)
    try {
      // Instructions save separately, so always send the latest saved text rather than the draft's copy.
      await post('/api/preferences', { ...draft, nickname: draft.nickname.trim(), customInstructions: saved.customInstructions, detailedReplies: saved.detailedReplies, progressUpdates: saved.progressUpdates, favoriteModels: saved.favoriteModels })
      await refresh()
      setPreview(null)
      setDraft((d) => ({ ...d, nickname: d.nickname.trim() }))
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Preferences were not saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Make {saved.nickname} yours, set personal preferences, and manage the model and connection.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={(v) => onTabChange(v as SettingsTab)} className="min-h-0 flex-1 gap-0">
          <TabsList className="mx-6">
            <TabsTrigger value="tot">Companion</TabsTrigger>
            <TabsTrigger value="instructions">Preferences</TabsTrigger>
            <TabsTrigger value="model">Model</TabsTrigger>
            <TabsTrigger value="connection">Connection</TabsTrigger>
          </TabsList>
          <TabsContent value="tot" className="flex min-h-0 flex-col">
            <PreferencesForm draft={draft} change={change} save={save} nameValid={nameValid} hapstack={state.hapstack} onError={onError} />
            <DialogFooter className="m-0 items-center border-t px-6 py-3 sm:justify-between">
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {dirty ? 'Previewing unsaved changes.' : 'All changes saved.'}
              </p>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={() => change(saved)}>
                  Discard
                </Button>
                <Button type="submit" form="preferences-form" disabled={!dirty || saving || !nameValid}>
                  {saving && <Spinner data-icon="inline-start" />}
                  Save
                </Button>
              </div>
            </DialogFooter>
          </TabsContent>
          <TabsContent value="instructions" className="flex min-h-0 flex-col">
            <InstructionsForm open={open} name={saved.nickname} onError={onError} refresh={refresh} />
          </TabsContent>
          <TabsContent value="model" className="overflow-y-auto px-6 py-5">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="settings-model">Lead model</FieldLabel>
                <ModelPicker id="settings-model" onError={onError} onChanged={() => void refresh()} size="default" className="w-full" locked={activeWork ? 'Finish or reconcile the current work first.' : null} />
                <FieldDescription>
                  {activeWork
                    ? 'Finish or reconcile the current work before changing the model.'
                    : `Applies to new requests. ${saved.nickname} works across all ${state.discovery?.projects.length ?? 0} projects T3 authorizes.`}
                </FieldDescription>
              </Field>
              <RefreshDiscoveryButton onError={onError} onDone={() => void refresh()} />
              <Separator />
              <FieldSet>
                <FieldLegend variant="label">Projects in reach</FieldLegend>
                <FieldDescription>Read from T3. Add or remove projects in T3 Code.</FieldDescription>
                <ul className="flex flex-col gap-1 text-sm">
                  {(state.discovery?.projects ?? []).map((project) => (
                    <li key={project.id} className="flex min-w-0 items-baseline justify-between gap-3 rounded-md px-1 py-0.5">
                      <span className="truncate font-medium">{project.title}</span>
                      <span className="truncate font-mono text-xs text-muted-foreground">{project.workspaceRoot}</span>
                    </li>
                  ))}
                </ul>
              </FieldSet>
            </FieldGroup>
          </TabsContent>
          <TabsContent value="connection" className="overflow-y-auto px-6 py-5">
            <FieldGroup>
              <ConnectionSummary state={state} />
              <ConnectForm state={state} onError={onError} />
              <ManagedCoordinator state={state} onError={onError} refresh={refresh} />
              <Separator />
              <FieldSet>
                <FieldLegend variant="label">Integrations</FieldLegend>
                <FieldDescription>Detected locally, verified by T3.</FieldDescription>
                <IntegrationList state={state} />
              </FieldSet>
              {state.dataDir && (
                <Field>
                  <FieldTitle>Local history</FieldTitle>
                  <FieldDescription>Conversation, project knowledge, goals and work references are stored on this device.</FieldDescription>
                  <code className="rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all">{state.dataDir}</code>
                </Field>
              )}
            </FieldGroup>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

function ConnectionSummary({ state }: { state: Meta }) {
  const c = state.connection
  if (!c) return <Alert><AlertDescription>T3 is not connected.</AlertDescription></Alert>
  const expired = c.expiresAt < Date.now()
  return (
    <Alert variant={expired ? 'destructive' : 'default'}>
      <AlertDescription>
        {expired ? 'Authorization expired. Reconnect below.' : `Connected to ${c.label ?? c.endpoint}`}
        {c.version ? ` · T3 ${c.version}` : ''}. Authorization {expired ? 'expired' : 'expires'} {new Date(c.expiresAt).toLocaleString()}.
        {state.connectionError ? ` ${state.connectionError}` : ''}
      </AlertDescription>
    </Alert>
  )
}

function ManagedCoordinator({ state, onError, refresh }: { state: Meta; onError: (message: string) => void; refresh: () => Promise<void> }) {
  const runtime = state.runtime
  const [busy, setBusy] = useState(false)
  const [approval, setApproval] = useState<string | null>(null)
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')
  const [runtimeMode, setRuntimeMode] = useState('')
  if (!runtime) return null
  const providers = runtime.managedCatalog?.providers.filter(provider => provider.canRunChildTask) ?? []
  const provider = providers.find(provider => provider.providerInstanceId === providerId)
  const selected = runtime.managedSelection
  async function action(path: string, input = {}) {
    setBusy(true)
    try {
      const result = await post<{ url?: string }>(path, input)
      if (result.url) setApproval(result.url)
      await refresh()
    } catch (error) { onError(error instanceof Error ? error.message : 'Coordinator setup could not continue.') }
    finally { setBusy(false) }
  }
  const managedActive = runtime.coordinatorRole === 'managed'
  return <FieldSet>
    <FieldLegend variant="label">Tot coordinator</FieldLegend>
    <FieldDescription>
      {managedActive ? 'Tot runs in its own managed T3 environment.' : 'Tot is using the existing T3 coordinator until a safe handoff completes.'}
      {' '}Project workers, Files, Changes, and Browser stay in your normal T3 environment.
    </FieldDescription>
    <p className="text-xs text-muted-foreground">{runtime.runtime ? `Pinned T3 ${runtime.runtime.version} · ${runtime.runtime.phase}` : 'The managed runtime is not installed.'}</p>
    {runtime.runtime?.error && <p role="status" className="text-sm text-destructive">{runtime.runtime.error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void action('/api/runtime/install')}>{runtime.runtime ? 'Check managed service' : 'Install managed service'}</Button>
      {runtime.runtime && <Button size="sm" variant="outline" disabled={busy} onClick={() => void action('/api/runtime/authorize')}>Authorize coordinator on Linux</Button>}
      {runtime.managed && <Button size="sm" variant="outline" disabled={busy} onClick={() => void action('/api/runtime/discover')}>Refresh coordinator models</Button>}
    </div>
    {approval && <p className="text-sm">Open <a className="underline" href={approval} target="_blank" rel="noreferrer">T3 approval</a> on the Linux host running Tot. This private loopback address is unavailable from the Mac. Approval expires after ten minutes.</p>}
    {runtime.managedCatalog && !managedActive && <>
      <Field>
        <FieldLabel htmlFor="managed-provider">Coordinator provider</FieldLabel>
        <select id="managed-provider" className="h-9 rounded-md border bg-background px-2 text-sm" value={providerId} onChange={event => { setProviderId(event.target.value); setModelId('') }}>
          <option value="">Choose a provider in the managed environment</option>
          {providers.map(provider => <option key={provider.providerInstanceId} value={provider.providerInstanceId}>{provider.displayName ?? provider.providerInstanceId}</option>)}
        </select>
      </Field>
      <Field>
        <FieldLabel htmlFor="managed-model">Coordinator model</FieldLabel>
        <select id="managed-model" className="h-9 rounded-md border bg-background px-2 text-sm" value={modelId} onChange={event => setModelId(event.target.value)}>
          <option value="">Choose an advertised model</option>
          {provider?.models.map(model => <option key={model.id} value={model.id}>{model.label ?? model.id}</option>)}
        </select>
      </Field>
      <Field>
        <FieldLabel htmlFor="managed-access">Coordinator access</FieldLabel>
        <select id="managed-access" className="h-9 rounded-md border bg-background px-2 text-sm" value={runtimeMode} onChange={event => setRuntimeMode(event.target.value)}>
          <option value="">Choose supported access</option>
          {(provider?.runtimeModes ?? ['approval-required', 'auto-accept-edits', 'full-access']).map(mode => <option key={mode} value={mode}>{mode}</option>)}
        </select>
      </Field>
      <Button size="sm" variant="outline" disabled={busy || !providerId || !modelId || !runtimeMode} onClick={() => void action('/api/runtime/selection', { role: 'managed', environmentId: runtime.managed?.environmentId, providerId, modelId, runtimeMode })}>Save managed coordinator choice</Button>
      {selected && <p className="text-xs text-muted-foreground">Saved {selected.providerTitle} · {selected.modelTitle} · {selected.runtimeMode}. Model options remain available in the lead model control after activation.</p>}
    </>}
    {runtime.migration && <p role="status" className="text-sm">Handoff {runtime.migration.phase}.{runtime.migration.error ? ` ${runtime.migration.error}` : ''}</p>}
    <div className="flex flex-wrap gap-2">
      {!managedActive && selected && <Button size="sm" disabled={busy} onClick={() => void action('/api/runtime/prepare', { direction: 'managed' })}>Prepare safe handoff</Button>}
      {managedActive && <Button size="sm" variant="outline" disabled={busy} onClick={() => void action('/api/runtime/prepare', { direction: 'worker' })}>Prepare rollback</Button>}
      {runtime.migration?.phase === 'awaiting-quiescence' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void action('/api/runtime/cancel')}>Cancel pending handoff</Button>}
    </div>
    <FieldDescription>Handoff waits for the current turn and accepted workers to finish. It preserves the conversation, queued requests, stopped work, and old execution references.</FieldDescription>
  </FieldSet>
}

type PreferencesFormProps = {
  draft: Preferences
  change: (next: Partial<Preferences>) => void
  save: (event: React.FormEvent) => void
  nameValid: boolean
}

function PreferencesForm({ draft, change, save, nameValid, hapstack, onError }: PreferencesFormProps & { hapstack?: HapstackInfo; onError: (message: string) => void }) {
  const { reducedMotion, saved } = usePreferences()
  return (
    <form id="preferences-form" onSubmit={save} className="min-h-0 overflow-y-auto px-6 py-5">
      <FieldGroup className="gap-6">
        <div className="flex items-center gap-4 rounded-2xl border bg-gradient-to-b from-card to-muted/40 p-4">
          <Companion className="size-20" shadow label={`Preview of ${draft.nickname || 'Tot'}`} />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold tracking-tight">{draft.nickname || 'Tot'}</p>
            <p className="text-sm text-muted-foreground">
              {companionArt[draft.appearance].label} in {companionColors[draft.color].label.toLowerCase()}
              {draft.motion && !reducedMotion ? ', hopping now and then' : ', holding still'}
            </p>
          </div>
        </div>

        <FieldSet>
          <FieldLegend variant="label">Appearance</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={draft.appearance}
            onValueChange={(value) => value && change({ appearance: value as Preferences['appearance'] })}
            className="grid w-full grid-cols-3"
          >
            {appearances.map((appearance) => (
              <ToggleGroupItem key={appearance} value={appearance} aria-label={companionArt[appearance].label} className="h-auto flex-col gap-1.5 rounded-xl py-3 data-[state=on]:border-primary data-[state=on]:bg-primary/5">
                <Companion appearance={appearance} className="size-14" motion={false} />
                <span className="text-xs">{companionArt[appearance].label}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Color</FieldLegend>
          <ToggleGroup
            type="single"
            spacing={2}
            value={draft.color}
            onValueChange={(value) => value && change({ color: value as Preferences['color'] })}
            className="justify-start"
          >
            {colors.map((color) => (
              <ToggleGroupItem key={color} value={color} aria-label={companionColors[color].label} title={companionColors[color].label} className="size-9 min-w-9 rounded-full p-0 data-[state=on]:bg-transparent data-[state=on]:ring-2 data-[state=on]:ring-offset-2 data-[state=on]:ring-[var(--swatch)]" style={{ '--swatch': companionColors[color].hex } as React.CSSProperties}>
                <span className="size-6 rounded-full bg-[var(--swatch)] shadow-inner" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Theme</FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={2}
            value={draft.theme}
            onValueChange={(value) => value && change({ theme: value as Theme })}
            className="grid w-full grid-cols-3"
          >
            {themes.map(({ value, label, icon: Icon }) => (
              <ToggleGroupItem key={value} value={value} className="rounded-lg data-[state=on]:border-primary data-[state=on]:bg-primary/5">
                <Icon data-icon="inline-start" />
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <Field data-invalid={!nameValid || undefined}>
          <FieldLabel htmlFor="nickname">Name</FieldLabel>
          <Input id="nickname" maxLength={32} value={draft.nickname} aria-invalid={!nameValid || undefined} onChange={(e) => change({ nickname: e.target.value })} />
          {!nameValid && <FieldDescription>Use a name of 1 to 32 characters.</FieldDescription>}
        </Field>

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="motion">Gentle motion</FieldLabel>
            <FieldDescription>
              {reducedMotion
                ? 'Your system has reduced motion turned on, so the companion stays still everywhere. This setting applies when that is off.'
                : 'An occasional hop and glance. While work runs, it gathers into drifting dots.'}
            </FieldDescription>
          </FieldContent>
          <Switch id="motion" checked={draft.motion} onCheckedChange={(motion) => change({ motion })} />
        </Field>

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="hapstack">Use Hapstack</FieldLabel>
            <FieldDescription>Engineering workflows kept up to date by Tot, for future requests. No global install.</FieldDescription>
          </FieldContent>
          <Switch id="hapstack" checked={draft.hapstack} onCheckedChange={(hapstack) => change({ hapstack })} />
        </Field>
        {saved.hapstack !== draft.hapstack && <p className="-mt-3 text-xs text-muted-foreground">Takes effect after you save.</p>}
        {hapstack?.version && <HapstackStatus hapstack={hapstack} onError={onError} />}
      </FieldGroup>
    </form>
  )
}

function hapstackStatusText(update: HapstackInfo['update'], checked: string) {
  if (!update) return null
  if (update.status === 'checking') return 'Checking for updates…'
  if (update.status === 'up_to_date') return `Up to date${checked}`
  if (update.status === 'check_failed') return `Couldn’t check for updates${checked}`
  if (update.status === 'incompatible') return `${update.availableVersion ?? 'A newer version'} is available but isn’t compatible with this Tot yet${checked}`
  return 'Not checked yet'
}

function HapstackIdentity({ hapstack }: { hapstack: HapstackInfo }) {
  const managed = hapstack.source === 'app-managed' ? 'Updated by Tot' : 'Bundled'
  return <span className="text-muted-foreground">
    {hapstack.commit && <> · <code className="font-mono" title={hapstack.commit}>{hapstack.commit.slice(0, 7)}</code></>}
    {hapstack.source && <> · {managed}</>}
  </span>
}

/** Active bundle and its automatic update check. New requests use the active version; running work keeps its own. */
function HapstackStatus({ hapstack, onError }: { hapstack: HapstackInfo; onError: (message: string) => void }) {
  const [requesting, setRequesting] = useState(false)
  const update = hapstack.update
  const checking = requesting || update?.status === 'checking'
  const checked = update?.lastChecked ? ` · checked ${relativeTime(update.lastChecked)}` : ''
  const status = hapstackStatusText(update, checked)
  async function check() {
    setRequesting(true)
    try { await post('/api/hapstack/check', {}) }
    catch (e) { onError(e instanceof Error ? e.message : 'The update check could not start.') }
    finally { setRequesting(false) }
  }
  return (
    <div className="-mt-3 flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">Hapstack {hapstack.version}</span>
          <HapstackIdentity hapstack={hapstack} />
        </span>
        {update && (
          <Button type="button" variant="ghost" size="xs" disabled={checking} onClick={check}>
            {checking && <Spinner data-icon="inline-start" />}
            {update.status === 'check_failed' ? 'Retry' : 'Check now'}
          </Button>
        )}
      </div>
      {status && <p role="status" className={update?.status === 'check_failed' ? 'text-destructive' : 'text-muted-foreground'}>{status}</p>}
      {update?.status === 'check_failed' && update.error && <p className="break-words text-muted-foreground">{update.error}</p>}
      {update?.automatic && <p className="text-muted-foreground">Checks automatically every {Math.round(update.checkIntervalMs / 3600000) || 1} hours. New requests use the active version; running work keeps the one it started with.</p>}
    </div>
  )
}

const INSTRUCTIONS_MAX = 6000

/** Standing guidance saved on its own, so it never carries an unsaved Companion preview with it. */
function InstructionsForm({ open, name, onError, refresh }: { open: boolean; name: string; onError: (message: string) => void; refresh: () => Promise<void> }) {
  const { saved } = usePreferences()
  const [text, setText] = useState(saved.customInstructions)
  const [detailedReplies, setDetailedReplies] = useState(saved.detailedReplies)
  const [progressUpdates, setProgressUpdates] = useState(saved.progressUpdates)
  const [saving, setSaving] = useState(false)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) {
      setText(saved.customInstructions)
      setDetailedReplies(saved.detailedReplies)
      setProgressUpdates(saved.progressUpdates)
    }
    wasOpen.current = open
  }, [open, saved.customInstructions, saved.detailedReplies, saved.progressUpdates])

  const dirty = text !== saved.customInstructions || detailedReplies !== saved.detailedReplies || progressUpdates !== saved.progressUpdates

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    try {
      await post('/api/preferences', { ...saved, customInstructions: text, detailedReplies, progressUpdates })
      await refresh()
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Instructions were not saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="flex min-h-0 flex-col">
      <div className="min-h-0 overflow-y-auto px-6 py-5">
        <FieldGroup>
          <FieldDescription>{name}'s role is built in. These preferences tailor your conversations from the next request.</FieldDescription>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="detailed-replies">Detailed replies</FieldLabel>
              <FieldDescription>More explanation and context. Off keeps replies brief.</FieldDescription>
            </FieldContent>
            <Switch id="detailed-replies" checked={detailedReplies} onCheckedChange={setDetailedReplies} />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="progress-updates">Progress updates</FieldLabel>
              <FieldDescription>Brief updates during longer work. Blockers and results always come through.</FieldDescription>
            </FieldContent>
            <Switch id="progress-updates" checked={progressUpdates} onCheckedChange={setProgressUpdates} />
          </Field>
          <Separator />
          <Field>
          <FieldLabel htmlFor="custom-instructions">Additional guidance <span className="font-normal text-muted-foreground">(optional)</span></FieldLabel>
          <Textarea
            id="custom-instructions"
            value={text}
            maxLength={INSTRUCTIONS_MAX}
            onChange={(e) => setText(e.target.value)}
            placeholder="For example: prefer small PRs, or explain unfamiliar terms."
            className="min-h-28 resize-y"
          />
          <FieldDescription>
            Your preferences supplement {name}'s role and preserve repository rules and approval requirements.
          </FieldDescription>
        </Field>
        </FieldGroup>
      </div>
      <DialogFooter className="m-0 items-center border-t px-6 py-3 sm:justify-between">
        <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {dirty ? 'Unsaved changes · ' : ''}
          {text.length}/{INSTRUCTIONS_MAX}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={() => {
            setText(saved.customInstructions)
            setDetailedReplies(saved.detailedReplies)
            setProgressUpdates(saved.progressUpdates)
          }}>
            Discard
          </Button>
          <Button type="submit" disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Save
          </Button>
        </div>
      </DialogFooter>
    </form>
  )
}
