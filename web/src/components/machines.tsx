import { readPairingLink } from "../../../desktop/pairing-link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { MonitorIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { QrScanButton } from "@/components/qr-scanner";

export function MachineControls({
  onDone,
  initialLink = "",
}: {
  onDone?: () => void;
  initialLink?: string;
}) {
  const [deviceLabel, setDeviceLabel] = useState("This device");
  const [link, setLink] = useState(initialLink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(false);
  const [revision, setRevision] = useState(0);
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
        throw new Error("Could not remove access. Revoke this device from another paired device.");
      forgetMachine(record);
      refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The host did not answer.");
    } finally {
      setBusy(false);
    }
  }
  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await pairMachine(readPairingLink(link), deviceLabel);
      setLink("");
      onDone?.();
      refresh();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Pairing failed. Check Tailscale on both devices.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <FieldGroup data-revision={revision} className="gap-5">
      {savedMachines().length > 0 && (
        <Field>
          <FieldTitle>Saved hosts</FieldTitle>
          {savedMachines().map((record) => (
            <div key={record.deviceId} className="tot-card flex flex-col gap-2 p-3.5">
              <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <span className="min-w-0 truncate">{record.label}</span>
                {record.deviceId === currentMachine()?.deviceId && (
                  <span className={cn("tot-status-chip", "text-(--tot-settled)")}>Connected</span>
                )}
              </div>
              <div className="break-all text-xs text-muted-foreground">{record.endpoint}</div>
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
                  Forget
                </Button>
              </div>
            </div>
          ))}
        </Field>
      )}
      <form onSubmit={connect} className="flex flex-col gap-4">
        <FieldDescription>
          On the host or any device with chat and control, open Settings → Host & devices → Pair
          device. Scan its QR code or paste its link. Both devices need Tailscale; the link needs no
          other approval.
        </FieldDescription>
        <Field>
          <FieldLabel htmlFor="tot-pairing-link">Pairing link</FieldLabel>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="tot-pairing-link"
              value={link}
              maxLength={8192}
              required
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setLink(event.target.value);
                setScanned(false);
              }}
              placeholder="Paste the link from your Tot host"
              className="min-w-0 flex-1"
            />
            <QrScanButton
              disabled={busy}
              title="Scan pairing code"
              description="On your Tot host, open Settings → Host & devices → Pair device, then point this camera at its QR code."
              accept={(value) => {
                try {
                  readPairingLink(value);
                } catch (problem) {
                  return problem instanceof Error
                    ? problem.message
                    : "That QR code is not a Tot pairing link.";
                }
                setLink(value);
                setScanned(true);
                setError(null);
              }}
            />
          </div>
          {scanned && (
            <FieldDescription role="status">
              Pairing code scanned. Check the device name, then connect.
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="machine-device-name">Device name</FieldLabel>
          <Input
            id="machine-device-name"
            value={deviceLabel}
            required
            maxLength={64}
            onChange={(event) => setDeviceLabel(event.target.value)}
          />
        </Field>
        <Button
          type="submit"
          className="self-start"
          disabled={busy || !link.trim() || !deviceLabel.trim()}
        >
          {busy ? "Connecting…" : "Connect to host"}
        </Button>
      </form>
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
  const [initialLink, setInitialLink] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).has("tot-pair") ? location.href : "",
  );
  const [open, setOpen] = useState(Boolean(initialLink));
  useEffect(() => {
    if (initialLink) history.replaceState(null, "", location.pathname + location.search);
  }, [initialLink]);
  const selected = currentMachine();
  const [deviceAccess, setDeviceAccess] = useState<{
    requiresPairing: boolean;
    paired: boolean;
  } | null>(null);
  // Bootstrap must run before choosing the authenticated machine. Cleanup aborts the probe.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect
  useEffect(() => {
    if (hosted) return;
    const controller = new AbortController();
    let active = true;
    void fetch("/api/device-access", {
      credentials: "same-origin",
      redirect: "error",
      signal: controller.signal,
    })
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
      controller.abort();
    };
  }, []);
  if (!hosted && !deviceAccess)
    return (
      <p role="status" className="sr-only">
        Checking your Tot connection
      </p>
    );
  const unpaired = (hosted || deviceAccess?.requiresPairing) && !deviceAccess?.paired && !selected;
  const finishPairing = () => {
    setOpen(false);
    setInitialLink("");
  };
  const switcher = !unpaired && Boolean(initialLink);
  return (
    <>
      {unpaired ? (
        <main className="flex min-h-dvh items-center justify-center overflow-y-auto bg-background p-5 sm:p-6">
          <div className="flex w-full max-w-md flex-col gap-7 sm:max-w-lg">
            <header className="flex flex-col items-center gap-4 text-center">
              <img
                src="/assets/tot-pebble-face.png"
                alt=""
                aria-hidden
                className="size-16 object-contain drop-shadow-sm"
              />
              <div className="flex flex-col gap-2">
                <h1 className="text-2xl font-medium tracking-[-0.15px] text-balance">
                  Connect to your Tot host
                </h1>
                <p className="text-[0.95rem] leading-relaxed text-balance text-muted-foreground">
                  Pair this device once to continue your conversation.
                </p>
              </div>
            </header>
            <div className="tot-card rounded-2xl p-5">
              <MachineControls initialLink={initialLink} onDone={finishPairing} />
            </div>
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
            <MachineControls initialLink={initialLink} onDone={finishPairing} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
