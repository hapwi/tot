import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { MonitorIcon } from 'lucide-react'
import { currentMachine, forgetMachine, hosted, machineEpoch, pairMachine, savedMachines, selectMachine, subscribeMachines, type Machine } from '@/lib/machines'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

function MachineControls({ onDone }: { onDone?: () => void }) {
  const [deviceLabel, setDeviceLabel] = useState('This browser')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  async function revoke(record: Machine) {
    setBusy(true); setError(null)
    try {
      const response = await fetch(`${record.endpoint}/pairing/revoke`, { method: 'POST', mode: 'cors', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${record.accessToken}`, 'X-Tot-Instance': record.instanceId, 'X-Tot-Request': '1' } })
      if (!response.ok) throw new Error('Could not confirm revocation. Revoke this device from the host terminal.')
      forgetMachine(record); refresh()
    } catch (error) { setError(error instanceof Error ? error.message : 'The machine did not answer.') }
    finally { setBusy(false) }
  }
  return <div className="space-y-5" data-revision={revision}>
    <p className="text-sm text-muted-foreground">Your machine stays online and keeps your chat, memory, projects, and T3 approvals. Your browser connects directly to its HTTPS address.</p>
    <div className="space-y-2">
      {savedMachines().map(record => <div key={record.deviceId} className="space-y-2 rounded-lg border p-3">
        <div className="font-medium">{record.label}{record.deviceId === currentMachine()?.deviceId ? ' · selected' : ''}</div>
        <div className="break-all text-xs text-muted-foreground">{record.endpoint} · {record.scopes.length === 1 ? 'Read only' : 'Control'} · expires {new Date(record.expiresAt).toLocaleDateString()}</div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => { selectMachine(record); onDone?.() }}>Connect</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void revoke(record)}>Revoke device</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { forgetMachine(record); refresh() }}>Forget here</Button>
        </div>
      </div>)}
    </div>
    <div className="space-y-3 border-t pt-4">
      <label className="grid gap-2 text-sm">Device name<Input value={deviceLabel} maxLength={64} onChange={event => setDeviceLabel(event.target.value)} /></label>
      <label className="grid gap-2 text-sm">Add a machine with its private invitation<Input type="file" accept="application/json,.json" disabled={busy} onChange={async event => {
        const file = event.target.files?.[0]; event.target.value = ''; if (!file) return
        setBusy(true); setError(null)
        try {
          if (file.size > 8192) throw new Error('Choose a private invitation smaller than 8 KiB.')
          await pairMachine(JSON.parse(await file.text()), deviceLabel); onDone?.(); refresh()
        } catch (error) { setError(error instanceof Error ? error.message : 'Pairing failed.') }
        finally { setBusy(false) }
      }} /></label>
      <p className="text-xs text-muted-foreground">On the host, run the pairing command for this exact website origin. Select its file here within five minutes. Keep its contents out of chat. Forgetting here does not revoke host access.</p>
      <code className="block break-all text-xs">{location.origin}</code>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

export function Machines({ children }: { children: ReactNode }) {
  const epoch = useSyncExternalStore(subscribeMachines, machineEpoch)
  const [open, setOpen] = useState(false)
  const selected = currentMachine()
  const unpaired = hosted && !selected
  return <>
    {unpaired ? <main className="flex min-h-dvh items-center justify-center p-6"><div className="w-full max-w-lg space-y-5"><h1 className="text-xl font-semibold">Connect your Tot machine</h1><MachineControls /></div></main> : <div key={epoch}>{children}</div>}
    {!unpaired && <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline" size="icon" aria-label="Machines" className="fixed right-14 top-3 z-50 size-9 rounded-xl bg-background/90"><MonitorIcon /></Button></DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-auto"><DialogHeader><DialogTitle>Your machines</DialogTitle><DialogDescription>{selected?.label ?? 'This local Tot instance'}</DialogDescription></DialogHeader><MachineControls onDone={() => setOpen(false)} /></DialogContent>
    </Dialog>}
  </>
}
