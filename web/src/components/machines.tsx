import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FileKeyIcon, MonitorIcon } from "lucide-react";
import {
  currentMachine,
  forgetMachine,
  hosted,
  machineEpoch,
  pairMachine,
  savedMachines,
  selectMachine,
  subscribeMachines,
  type Machine,
} from "@/lib/machines";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function MachineControls({ onDone }: { onDone?: () => void }) {
  const [deviceLabel, setDeviceLabel] = useState("This browser");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const refresh = () => setRevision((value) => value + 1);
  async function revoke(record: Machine) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${record.endpoint}/pairing/revoke`, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${record.accessToken}`,
          "X-Tot-Instance": record.instanceId,
          "X-Tot-Request": "1",
        },
      });
      if (!response.ok)
        throw new Error("Could not confirm revocation. Revoke this device from the host terminal.");
      forgetMachine(record);
      refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The machine did not answer.");
    } finally {
      setBusy(false);
    }
  }
  async function connect(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      if (file.size > 8192)
        throw new Error(
          "That is not a Tot connection file. Create a new one on your Tot computer.",
        );
      await pairMachine(JSON.parse(await file.text()), deviceLabel);
      onDone?.();
      refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Pairing failed.");
    } finally {
      setBusy(false);
    }
  }
  const command = `node scripts/pair-machine.ts grant --origin ${location.origin} --label "My computer" --access control --out tot-connection.json`;
  return (
    <FieldGroup data-revision={revision}>
      {savedMachines().length > 0 && (
        <Field>
          <FieldTitle>Connected machines</FieldTitle>
          {savedMachines().map((record) => (
            <div key={record.deviceId} className="flex flex-col gap-2 rounded-lg border p-3">
              <div className="font-medium">
                {record.label}
                {record.deviceId === currentMachine()?.deviceId ? " · in use" : ""}
              </div>
              <div className="break-all text-xs text-muted-foreground">
                {record.endpoint} · {record.scopes.length === 1 ? "Read only" : "Control"} · expires{" "}
                {new Date(record.expiresAt).toLocaleDateString()}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    selectMachine(record);
                    onDone?.();
                  }}
                >
                  Connect
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void revoke(record)}
                >
                  Remove access
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    forgetMachine(record);
                    refresh();
                  }}
                >
                  Forget in this browser
                </Button>
              </div>
            </div>
          ))}
          <FieldDescription>
            Remove access signs this browser out on the machine. Forget only clears it from this
            browser.
          </FieldDescription>
        </Field>
      )}
      <FieldSet>
        <FieldLegend>How to connect</FieldLegend>
        <FieldDescription>
          This website can only reach your Tot computer after you approve it there. Tot creates a
          one-time connection file on that computer, and choosing it here links this browser. The
          file works once and expires after five minutes.
        </FieldDescription>
        <FieldGroup>
          <Field>
            <FieldTitle>1. Create the file on your Tot computer</FieldTitle>
            <FieldDescription>
              In a terminal in your Tot folder on that computer, run the pairing command for this
              website.
            </FieldDescription>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant="link" size="sm" className="h-auto px-0">
                  Show command
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all">
                  {command}
                </code>
              </CollapsibleContent>
            </Collapsible>
          </Field>
          <Field>
            <FieldLabel htmlFor="machine-device-name">2. Name this browser</FieldLabel>
            <Input
              id="machine-device-name"
              value={deviceLabel}
              maxLength={64}
              onChange={(event) => setDeviceLabel(event.target.value)}
            />
            <FieldDescription>
              Shown on your Tot computer so you can recognize or remove it later.
            </FieldDescription>
          </Field>
          <Field>
            <FieldTitle>3. Choose the connection file</FieldTitle>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void connect(file);
              }}
            />
            <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileKeyIcon data-icon="inline-start" />
              {busy ? "Connecting…" : "Choose connection file"}
            </Button>
            <FieldDescription>
              Keep the file private and never paste it into chat. Delete it once you are connected.
            </FieldDescription>
          </Field>
        </FieldGroup>
      </FieldSet>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </FieldGroup>
  );
}

export function Machines({ children }: { children: ReactNode }) {
  const epoch = useSyncExternalStore(subscribeMachines, machineEpoch);
  const [open, setOpen] = useState(false);
  const selected = currentMachine();
  const [deviceAccess, setDeviceAccess] = useState<{
    requiresPairing: boolean;
    paired: boolean;
  } | null>(null);
  useEffect(() => {
    if (hosted) return;
    let active = true;
    void fetch("/api/device-access", { credentials: "same-origin", redirect: "error" })
      .then(async (response) =>
        response.ok ? response.json() : { requiresPairing: false, paired: false },
      )
      .then((value) => {
        if (active) setDeviceAccess(value);
      })
      .catch(() => {
        if (active) setDeviceAccess({ requiresPairing: false, paired: false });
      });
    return () => {
      active = false;
    };
  }, []);
  if (!hosted && !deviceAccess)
    return (
      <p role="status" className="sr-only">
        Checking your Tot connection
      </p>
    );
  const unpaired = (hosted || deviceAccess?.requiresPairing) && !deviceAccess?.paired && !selected;
  const switcher = !unpaired && (hosted || selected);
  return (
    <>
      {unpaired ? (
        <main className="flex min-h-dvh items-center justify-center p-6">
          <div className="flex w-full max-w-lg flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h1 className="text-xl font-semibold">Connect your Tot computer</h1>
              <p className="text-sm text-muted-foreground">
                Tot runs on your own computer, which keeps your chat, memory, projects, and T3
                approvals. Connect this browser to it once to use Tot here.
              </p>
            </div>
            <MachineControls />
          </div>
        </main>
      ) : (
        <div key={epoch}>{children}</div>
      )}
      {switcher && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label="Machines"
              className="fixed right-14 top-3 z-50 size-9 rounded-xl bg-background/90"
            >
              <MonitorIcon />
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] overflow-auto">
            <DialogHeader>
              <DialogTitle>Your machines</DialogTitle>
              <DialogDescription>
                {selected ? `Using ${selected.label}` : "Not connected to a machine"}
              </DialogDescription>
            </DialogHeader>
            <MachineControls onDone={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
