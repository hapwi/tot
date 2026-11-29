import { useEffect, useState } from "react";
import { CheckIcon, ChevronRightIcon, CopyIcon, PlusIcon, RefreshCwIcon } from "@/components/icons";
import { post } from "@/lib/api";
import { currentMachine, forgetMachine } from "@/lib/machines";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { pairingLink } from "../../../desktop/pairing-link";
import { QrCode } from "@/components/qr-code";
import type { PairingInvitation } from "../../../src/shared/pairing";
import type { PrivateNetworkStatus } from "../../../src/private-network";
import { MachineControls } from "@/components/machines";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

type Host = {
  instanceId: string;
  host: {
    name: string;
    platform: string;
    endpoint: string;
    canManageDevices: boolean;
    canManageHost?: boolean;
    currentDeviceId?: string | null;
    network: PrivateNetworkStatus | null;
    networkManaged: boolean;
    builtinNetwork?: PrivateNetworkStatus | null;
  };
  devices: {
    deviceId: string;
    label: string;
    deviceLabel: string;
    scopes: string[];
    expiresAt: number | null;
    revokedAt: number | null;
  }[];
};

export function HostConnections({
  onError,
  onboarding = false,
  pairRequest = 0,
}: {
  onError: (message: string) => void;
  onboarding?: boolean;
  pairRequest?: number;
}) {
  return <HostConnectionsContent {...useHostConnectionsController({ onError, onboarding, pairRequest })} />;
}

function useHostConnectionsController({
  onError,
  onboarding = false,
  pairRequest = 0,
}: {
  onError: (message: string) => void;
  onboarding?: boolean;
  pairRequest?: number;
}) {
  const data = useSetting<Host>(settingsSources.machines, (error) => onError(error.message));
  const [label, setLabel] = useState("My device");
  const [access, setAccess] = useState("control");
  const [clientOrigin, setClientOrigin] = useState("");
  const [modeDraft, setMode] = useState<"embedded" | "system" | null>(null);
  const [hostnameDraft, setHostname] = useState<string | null>(null);
  const mode = deriveHostConnectionsControllerMode(modeDraft, data, onboarding);
  const [portDraft, setPort] = useState<string | null>(null);
  const port = deriveHostConnectionsControllerPort(mode, portDraft, data);
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState<PairingInvitation | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pairing, setPairing] = useState(pairRequest > 0);
  useEffect(() => { if (pairRequest > 0) setPairing(true); }, [pairRequest]);
  const [unpairing, setUnpairing] = useState(false);
  const [now, setNow] = useState(Date.now);
  const load = async () => {
    await loadSetting<Host>(settingsSources.machines);
    setPort(null);
  };
  useEffect(() => {
    if (!invitation) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [invitation]);
  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await run();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The host did not confirm this change.");
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string, kind: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      onError("Copy is unavailable here. Select and copy the value in the field.");
    }
  }
  async function invite() {
    // A replacement link invalidates the previous unused invitation.
    if (invitation && invitation.expiresAt > Date.now())
      await post("/api/machines/revoke", { code: invitation.code });
    const next = await post<PairingInvitation>("/api/machines/invite", {
      origin: clientOrigin.trim() || data!.host.endpoint,
      label,
      access,
    });
    setInvitation(next);
    setNow(Date.now());
    setCopied(null);
  }
  const savedMode = data?.host.network?.mode ?? "system";
  const network = deriveHostConnectionsControllerNetwork(mode, data, savedMode);
  const deviceName = hostnameDraft ?? data?.host.builtinNetwork?.hostname ?? "tot";
  useEffect(() => {
    if (!data?.host.canManageHost || !data.host.builtinNetwork?.enabled) return;
    const timer = setInterval(
      () => void loadSetting<Host>(settingsSources.machines).catch(() => {}),
      3000,
    );
    return () => clearInterval(timer);
  }, [data?.host.canManageHost, data?.host.builtinNetwork?.enabled]);
  const remoteReady = data?.host.endpoint.startsWith("https:");
  const link = invitation ? pairingLink(invitation) : "";
  const expired = invitation ? now >= invitation.expiresAt : false;
  const devices = data?.devices.filter((device) => device.revokedAt === null) ?? [];
  const manage = data?.host.canManageDevices ?? false;
  const manageHost = data?.host.canManageHost ?? manage;
  const hostLabel = data?.host.name ?? "the host computer";
  const thisDevice = data?.host.currentDeviceId ?? null;
  async function revoke(deviceId: string) {
    await post("/api/machines/revoke", { deviceId });
    if (deviceId !== thisDevice) return load();
    // This device's access is gone; return to its pairing screen.
    const saved = currentMachine();
    if (saved?.deviceId === deviceId) forgetMachine(saved);
    else location.reload();
  }
  const tailscaleDescription = deriveHostConnectionsControllerTailscaleDescription(
    mode,
    network,
    data,
  );

  return {
    access,
    action,
    busy,
    clientOrigin,
    copied,
    copy,
    data,
    deviceName,
    devices,
    expired,
    hostLabel,
    invitation,
    invite,
    label,
    link,
    load,
    manage,
    manageHost,
    mode,
    network,
    now,
    onboarding,
    pairing,
    port,
    remoteReady,
    revoke,
    setAccess,
    setClientOrigin,
    setHostname,
    setInvitation,
    setLabel,
    setMode,
    setPairing,
    setPort,
    setUnpairing,
    tailscaleDescription,
    thisDevice,
    unpairing,
  };
}

function HostConnectionsContent(viewState: ReturnType<typeof useHostConnectionsController>) {
  const {
    action,
    busy,
    copied,
    copy,
    data,
    deviceName,
    hostLabel,
    load,
    manageHost,
    mode,
    network,
    onboarding,
    port,
    remoteReady,
    setHostname,
    setInvitation,
    setMode,
    setPort,
    tailscaleDescription,
  } = viewState;

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection
        title="Tot host"
        action={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh connections"
            disabled={busy}
            onClick={() => void action(load)}
          >
            <RefreshCwIcon />
          </Button>
        }
      >
        <HostConnectionsContentSettingsRow sectionState={{ data, copied, copy }} />
        {manageHost ? (
          <SettingsRow
            title="Private connection"
            description={tailscaleDescription}
            control={
              <Switch
                aria-label="Enable Tailscale HTTPS"
                checked={network?.enabled ?? false}
                disabled={
                  busy || (!network?.available && !network?.enabled) || data?.host.networkManaged
                }
                onCheckedChange={(enabled) =>
                  void action(async () => {
                    await post("/api/machines/network", {
                      enabled,
                      port: Number(port),
                      mode,
                      hostname: deviceName,
                    });
                    setInvitation(null);
                    await load();
                  })
                }
              />
            }
          >
            {!data?.host.networkManaged && (
              <HostConnectionsContentDetails
                sectionState={{
                  mode,
                  busy,
                  data,
                  setMode,
                  setPort,
                  deviceName,
                  network,
                  setHostname,
                }}
              />
            )}
            {mode === "system" &&
              network?.available &&
              !network.enabled &&
              !data?.host.networkManaged && (
                <div className="flex items-center gap-3">
                  <FieldLabel htmlFor="tot-tailscale-port" className="text-xs font-normal">
                    HTTPS port
                  </FieldLabel>
                  <Input
                    id="tot-tailscale-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    disabled={busy}
                    onChange={(event) => setPort(event.target.value)}
                    className="h-7 w-24"
                  />
                  <span className="text-xs text-muted-foreground">
                    Use an available HTTPS port for this Tot host.
                  </span>
                </div>
              )}
          </SettingsRow>
        ) : (
          data && (
            <SettingsRow
              title="Tailscale HTTPS"
              description={
                remoteReady
                  ? `On. Only Tot on ${hostLabel} can change it.`
                  : `Off. Turn it on from Tot on ${hostLabel}.`
              }
            />
          )
        )}
      </SettingsSection>

      <div className={viewState.pairing ? "order-first" : undefined}><PairedDevicesSection viewState={viewState} /></div>

      {!onboarding && (
        <SettingsSection title="Other Tot hosts">
          <Collapsible>
            <SettingsRow
              title="Connect to another host"
              description="Paste a pairing link from another Tot host on your tailnet."
              control={
                <CollapsibleTrigger asChild>
                  <Button size="sm" variant="outline">
                    Add host
                  </Button>
                </CollapsibleTrigger>
              }
            >
              <CollapsibleContent>
                <MachineControls />
              </CollapsibleContent>
            </SettingsRow>
          </Collapsible>
        </SettingsSection>
      )}
    </div>
  );
}

function PairedDevicesSection({
  viewState,
}: {
  viewState: ReturnType<typeof useHostConnectionsController>;
}) {
  const {
    access,
    action,
    busy,
    clientOrigin,
    copied,
    copy,
    data,
    devices,
    expired,
    hostLabel,
    invitation,
    invite,
    label,
    link,
    manage,
    now,
    pairing,
    remoteReady,
    revoke,
    setAccess,
    setClientOrigin,
    setInvitation,
    setLabel,
    setPairing,
    setUnpairing,
    thisDevice,
    unpairing,
  } = viewState;

  return (
    <SettingsSection
      title="Devices"
      action={
        manage && (
          <Button size="sm" variant="outline" onClick={() => setPairing((value) => !value)}>
            <PlusIcon data-icon="inline-start" />
            Pair device
          </Button>
        )
      }
    >
      {manage && pairing && !remoteReady && (
        <SettingsRow
          title="Turn on Tailscale HTTPS first"
          description="Pairing links work only over your tailnet. Once it’s on, any of your Tailscale devices can use a link without other approval."
        />
      )}
      {manage && pairing && remoteReady && (
        <div className="flex flex-col gap-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="tot-device-label" className="text-ui-xs font-medium">
                Device name
              </FieldLabel>
              <Input
                id="tot-device-label"
                value={label}
                maxLength={64}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel id="tot-device-access-label" className="text-ui-xs font-medium">
                Access
              </FieldLabel>
              <ToggleGroup
                type="single"
                size="sm"
                spacing={0}
                value={access}
                aria-labelledby="tot-device-access-label"
                onValueChange={(value) => value && setAccess(value)}
                className="h-8 w-full gap-0.5 rounded-lg bg-muted p-0.5 ring-1 ring-border ring-inset"
              >
                {[
                  ["control", "Chat and control"],
                  ["read", "Read only"],
                ].map(([value, text]) => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    className="h-full flex-1 rounded-md! border-0 text-ui-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs dark:data-[state=on]:bg-accent"
                  >
                    {text}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
          </div>
          <Collapsible className="group/client">
            <CollapsibleTrigger className="focus-ring flex items-center gap-1 rounded-sm text-ui-xs text-muted-foreground hover:text-foreground">
              <ChevronRightIcon className="size-3.5 transition-transform group-data-[state=open]/client:rotate-90 motion-reduce:transition-none" />
              Pairing a separate web client
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <Field className="gap-1.5">
                <FieldLabel htmlFor="tot-client-origin" className="text-ui-xs font-medium">
                  Client website address
                </FieldLabel>
                <Input
                  id="tot-client-origin"
                  type="url"
                  value={clientOrigin}
                  onChange={(event) => setClientOrigin(event.target.value)}
                  placeholder="https://your-tot-client.example"
                />
                <FieldDescription>
                  Leave blank for the Tot app or a browser opening this host.
                </FieldDescription>
              </Field>
            </CollapsibleContent>
          </Collapsible>
          {invitation ? (
            <PairedDevicesSectionDetails
              sectionState={{
                expired,
                link,
                copy,
                copied,
                invitation,
                now,
                busy,
                label,
                action,
                invite,
                setInvitation,
              }}
            />
          ) : (
            <Button
              size="sm"
              className="self-start"
              disabled={busy || !label.trim()}
              onClick={() => void action(invite)}
            >
              Create pairing code
            </Button>
          )}
        </div>
      )}
      {data && !manage && (
        <SettingsRow
          title="Read-only access"
          description="This device can follow along. To pair or revoke devices, use a device with chat and control."
        />
      )}
      {devices.length === 0 ? (
        <SettingsRow
          title="No paired devices"
          description={
            remoteReady
              ? "Pair your phone or another computer on your tailnet."
              : "Turn on Tailscale HTTPS, then pair your other devices."
          }
        />
      ) : (
        devices.map((device) => {
          const mine = device.deviceId === thisDevice;
          return (
            <Dialog key={device.deviceId} open={mine && unpairing} onOpenChange={setUnpairing}>
              <PairedDevicesSectionSettingsRow
                sectionState={{
                  device,
                  mine,
                  now,
                  manage,
                  busy,
                  action,
                  revoke,
                  hostLabel,
                  setUnpairing,
                }}
              />
            </Dialog>
          );
        })
      )}
    </SettingsSection>
  );
}

function deriveHostConnectionsControllerTailscaleDescription(
  mode: "system" | "embedded",
  network: PrivateNetworkStatus | null | undefined,
  data: Host | undefined,
): string {
  return mode === "embedded"
    ? (network?.error ??
        (network?.state === "ready"
          ? `Connected at ${network.address}`
          : network?.enabled
            ? "Connecting Tot to your tailnet…"
            : "Give Tot its own private address. No Tailscale installation is needed on this host."))
    : !network
      ? "Loading…"
      : network.enabled
        ? network.address && network.address !== data?.host.endpoint
          ? `On at ${network.address}`
          : "On. Your other Tailscale devices can reach this host."
        : data?.host.networkManaged
          ? "Managed by this host’s existing network configuration."
          : !network.available
            ? (network.error ?? "Install Tailscale and sign in on this host to pair devices.")
            : "Private HTTPS for your other Tailscale devices. Signing in to Tailscale alone does not expose Tot.";
}

function deriveHostConnectionsControllerNetwork(
  mode: "system" | "embedded",
  data: Host | undefined,
  savedMode: "system" | "embedded",
): PrivateNetworkStatus | null | undefined {
  return mode === "embedded"
    ? (data?.host.builtinNetwork ?? data?.host.network)
    : mode === savedMode
      ? data?.host.network
      : { available: true, enabled: false, address: null, port: 8443, error: null };
}

function deriveHostConnectionsControllerPort(
  mode: "system" | "embedded",
  portDraft: string | null,
  data: Host | undefined,
): string {
  return mode === "embedded"
    ? "443"
    : (portDraft ??
        String(
          data?.host.network?.mode === "embedded" ? 8443 : (data?.host.network?.port ?? 8443),
        ));
}

function deriveHostConnectionsControllerMode(
  modeDraft: "system" | "embedded" | null,
  data: Host | undefined,
  onboarding: boolean,
): "system" | "embedded" {
  return (
    modeDraft ??
    data?.host.network?.mode ??
    (onboarding && data?.host.builtinNetwork?.available ? "embedded" : "system")
  );
}

function HostConnectionsContentDetails({
  sectionState,
}: {
  sectionState: {
    mode: Parameters<typeof HostConnectionsContent>[0]["mode"];
    busy: Parameters<typeof HostConnectionsContent>[0]["busy"];
    data: Parameters<typeof HostConnectionsContent>[0]["data"];
    setMode: Parameters<typeof HostConnectionsContent>[0]["setMode"];
    setPort: Parameters<typeof HostConnectionsContent>[0]["setPort"];
    deviceName: Parameters<typeof HostConnectionsContent>[0]["deviceName"];
    network: Parameters<typeof HostConnectionsContent>[0]["network"];
    setHostname: Parameters<typeof HostConnectionsContent>[0]["setHostname"];
  };
}) {
  const { mode, busy, data, setMode, setPort, deviceName, network, setHostname } = sectionState;
  return (
    <div className="flex flex-col gap-3">
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">
          Connection options
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <ToggleGroup
            type="single"
            value={mode}
            disabled={busy || data?.host.network?.enabled}
            onValueChange={(value) => {
              if (value === "embedded" || value === "system") {
                setMode(value);
                setPort(null);
              }
            }}
            aria-label="Private connection mode"
          >
            <ToggleGroupItem value="embedded">Built into Tot</ToggleGroupItem>
            <ToggleGroupItem value="system">Computer’s Tailscale</ToggleGroupItem>
          </ToggleGroup>
          {mode === "embedded" && (
            <Field>
              <FieldLabel htmlFor="tot-tailnet-name">Tot device name</FieldLabel>
              <Input
                id="tot-tailnet-name"
                value={deviceName}
                disabled={busy || network?.enabled}
                maxLength={63}
                onChange={(event) => setHostname(event.target.value)}
              />
              <FieldDescription>
                Appears as a separate device on your tailnet. Changing the connection address
                requires pairing devices again.
              </FieldDescription>
            </Field>
          )}
        </div>
      </details>
      {mode === "embedded" && network?.authUrl && (
        <a href={network.authUrl} target="_blank" rel="noreferrer" className="text-sm underline">
          Sign in to Tailscale
        </a>
      )}
      {mode === "embedded" && network?.state === "needs_https" && (
        <a
          href="https://login.tailscale.com/admin/dns"
          target="_blank"
          rel="noreferrer"
          className="text-sm underline"
        >
          Open Tailscale DNS settings
        </a>
      )}
      {mode === "embedded" && network?.state === "needs_approval" && (
        <a
          href="https://login.tailscale.com/admin/machines"
          target="_blank"
          rel="noreferrer"
          className="text-sm underline"
        >
          Approve Tot in Tailscale
        </a>
      )}
    </div>
  );
}

function PairedDevicesSectionSettingsRow({
  sectionState,
}: {
  sectionState: {
    device: {
      deviceId: string;
      label: string;
      deviceLabel: string;
      scopes: string[];
      expiresAt: number | null;
      revokedAt: number | null;
    };
    mine: boolean;
    now: Parameters<typeof PairedDevicesSection>[0]["viewState"]["now"];
    manage: Parameters<typeof PairedDevicesSection>[0]["viewState"]["manage"];
    busy: Parameters<typeof PairedDevicesSection>[0]["viewState"]["busy"];
    action: Parameters<typeof PairedDevicesSection>[0]["viewState"]["action"];
    revoke: Parameters<typeof PairedDevicesSection>[0]["viewState"]["revoke"];
    hostLabel: Parameters<typeof PairedDevicesSection>[0]["viewState"]["hostLabel"];
    setUnpairing: Parameters<typeof PairedDevicesSection>[0]["viewState"]["setUnpairing"];
  };
}) {
  const { device, mine, now, manage, busy, action, revoke, hostLabel, setUnpairing } = sectionState;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate">{device.deviceLabel}</span>
          {mine && <Badge variant="secondary">This device</Badge>}
        </span>
      }
      description={
        device.expiresAt !== null && device.expiresAt <= now
          ? "Access expired. Pair it again."
          : `${device.scopes.length === 1 ? "Read only" : "Chat and control"}${device.expiresAt === null ? " · Trusted until revoked" : ""}`
      }
      control={
        manage &&
        (mine ? (
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" disabled={busy}>
              Unpair device
            </Button>
          </DialogTrigger>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void action(() => revoke(device.deviceId))}
          >
            Revoke
          </Button>
        ))
      }
    >
      {mine && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Unpair this device?</DialogTitle>
            <DialogDescription>
              This device will lose access to {hostLabel}. You will need a new pairing link to
              reconnect.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setUnpairing(false)}>
              Keep paired
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void action(() => revoke(device.deviceId))}
            >
              Unpair device
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </SettingsRow>
  );
}

function HostConnectionsContentSettingsRow({
  sectionState,
}: {
  sectionState: {
    data: Parameters<typeof HostConnectionsContent>[0]["data"];
    copied: Parameters<typeof HostConnectionsContent>[0]["copied"];
    copy: Parameters<typeof HostConnectionsContent>[0]["copy"];
  };
}) {
  const { data, copied, copy } = sectionState;
  return (
    <SettingsRow
      title={data?.host.name ?? "Loading…"}
      description={data?.host.endpoint}
      control={
        data && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={copied === "address" ? "Address copied" : "Copy host address"}
            onClick={() => void copy(data.host.endpoint, "address")}
          >
            {copied === "address" ? <CheckIcon /> : <CopyIcon />}
          </Button>
        )
      }
    />
  );
}

function PairedDevicesSectionDetails({
  sectionState,
}: {
  sectionState: {
    expired: Parameters<typeof PairedDevicesSection>[0]["viewState"]["expired"];
    link: Parameters<typeof PairedDevicesSection>[0]["viewState"]["link"];
    copy: Parameters<typeof PairedDevicesSection>[0]["viewState"]["copy"];
    copied: Parameters<typeof PairedDevicesSection>[0]["viewState"]["copied"];
    invitation: Parameters<typeof PairedDevicesSection>[0]["viewState"]["invitation"];
    now: Parameters<typeof PairedDevicesSection>[0]["viewState"]["now"];
    busy: Parameters<typeof PairedDevicesSection>[0]["viewState"]["busy"];
    label: Parameters<typeof PairedDevicesSection>[0]["viewState"]["label"];
    action: Parameters<typeof PairedDevicesSection>[0]["viewState"]["action"];
    invite: Parameters<typeof PairedDevicesSection>[0]["viewState"]["invite"];
    setInvitation: Parameters<typeof PairedDevicesSection>[0]["viewState"]["setInvitation"];
  };
}) {
  const {
    expired,
    link,
    copy,
    copied,
    invitation,
    now,
    busy,
    label,
    action,
    invite,
    setInvitation,
  } = sectionState;
  if (!invitation) return null;
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      {!expired && (
        <QrCode
          value={link}
          label="Pairing QR code. Scan it with the other device's camera."
          className="size-44 shrink-0 self-center sm:self-start"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <p className="text-sm font-medium">
          {expired ? "This pairing code expired" : "Scan or open this on the other device"}
        </p>
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
            {link}
          </code>
          <Button
            size="xs"
            variant="ghost"
            disabled={expired}
            onClick={() => void copy(link, "link")}
          >
            {copied === "link" ? "Copied" : "Copy link"}
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground" role="status">
          {expired
            ? "Create a new one to pair a device."
            : `Point a phone's camera at the code, use Scan QR code in the other device's Tot app, or paste the link there. Works once, over Tailscale, with no other approval; expires in ${Math.max(1, Math.ceil((invitation.expiresAt - now) / 60000))} min.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || !label.trim()} onClick={() => void action(invite)}>
            New code
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || expired}
            onClick={() =>
              void action(async () => {
                await post("/api/machines/revoke", { code: invitation.code });
                setInvitation(null);
              })
            }
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
