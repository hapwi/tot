import { HostUpdateSettings } from "./host-update-settings";
import { useEffect, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  MonitorIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  SmartphoneIcon,
} from "lucide-react";
import { post } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { pairingLink } from "../../../desktop/pairing-link";
import type { PairingInvitation } from "../../../src/shared/pairing";
import type { PrivateNetworkStatus } from "../../../src/private-network";
import { MachineControls } from "@/components/machines";
import { WorkerEnvironments } from "@/components/worker-environments";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

type Host = {
  instanceId: string;
  host: {
    name: string;
    platform: string;
    endpoint: string;
    canManageDevices: boolean;
    canManageHost?: boolean;
    network: PrivateNetworkStatus | null;
    networkManaged: boolean;
  };
  devices: {
    deviceId: string;
    label: string;
    deviceLabel: string;
    scopes: string[];
    expiresAt: number;
    revokedAt: number | null;
  }[];
};

export function HostConnections({ onError }: { onError: (message: string) => void }) {
  const data = useSetting<Host>(settingsSources.machines, (error) => onError(error.message));
  const [label, setLabel] = useState("My device");
  const [access, setAccess] = useState("control");
  const [clientOrigin, setClientOrigin] = useState("");
  const [portDraft, setPort] = useState<string | null>(null);
  const port = portDraft ?? String(data?.host.network?.port ?? 8443);
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState<PairingInvitation | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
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
  const network = data?.host.network;
  const remoteReady = data?.host.endpoint.startsWith("https:");
  const link = invitation ? pairingLink(invitation) : "";
  const expired = invitation ? now >= invitation.expiresAt : false;
  const devices = data?.devices.filter((device) => !device.revokedAt) ?? [];
  const manage = data?.host.canManageDevices ?? false;
  const manageHost = data?.host.canManageHost ?? manage;
  const tailscaleDescription = !network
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
  return (
    <div className="flex flex-col gap-6">
      <SettingsSection
        title={data ? data.host.name : "This host"}
        icon={<ServerIcon />}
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
        <SettingsRow
          title="Address"
          description={data?.host.endpoint ?? "Loading…"}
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
        {manageHost ? (
          <SettingsRow
            title="Tailscale HTTPS"
            description={tailscaleDescription}
            control={
              <Switch
                aria-label="Enable Tailscale HTTPS"
                checked={network?.enabled ?? false}
                disabled={busy || !network?.available || data?.host.networkManaged}
                onCheckedChange={(enabled) =>
                  void action(async () => {
                    await post("/api/machines/network", { enabled, port: Number(port) });
                    setInvitation(null);
                    await load();
                  })
                }
              />
            }
          >
            {network?.available && !network.enabled && !data?.host.networkManaged && (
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
                  8443 keeps Tot apart from T3 Code.
                </span>
              </div>
            )}
          </SettingsRow>
        ) : (
          data && (
            <SettingsRow
              title="This device"
              description="Paired with this host. Network settings are managed on the host computer."
            />
          )
        )}
      </SettingsSection>

      <HostUpdateSettings manage={manage} onError={onError} />

      <WorkerEnvironments manage={manageHost} onError={onError} />

      <SettingsSection
        title="Paired devices"
        icon={<SmartphoneIcon />}
        action={
          manage && (
            <Button
              size="sm"
              variant="outline"
              disabled={!remoteReady}
              title={remoteReady ? undefined : "Turn on Tailscale HTTPS first."}
              onClick={() => setPairing((value) => !value)}
            >
              <PlusIcon data-icon="inline-start" />
              Pair device
            </Button>
          )
        }
      >
        {manage && pairing && (
          <div className="flex flex-col gap-4 px-4 py-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="tot-device-label">Device name</FieldLabel>
                <Input
                  id="tot-device-label"
                  value={label}
                  maxLength={64}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="tot-device-access">Access</FieldLabel>
                <select
                  id="tot-device-access"
                  className="h-8 rounded-md border bg-background px-2 text-sm"
                  value={access}
                  onChange={(event) => setAccess(event.target.value)}
                >
                  <option value="control">Chat and control</option>
                  <option value="read">Read only</option>
                </select>
              </Field>
            </div>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="-ml-2 self-start">
                  Separate web client
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-2">
                <Field>
                  <FieldLabel htmlFor="tot-client-origin">Client website address</FieldLabel>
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
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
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
                <p className="text-xs text-muted-foreground" role="status">
                  {expired
                    ? "Link expired. Create a new one."
                    : `Open on your other device or paste into its Tot app. Works once; expires in ${Math.max(1, Math.ceil((invitation.expiresAt - now) / 60000))} min.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy || !label.trim()}
                    onClick={() => void action(invite)}
                  >
                    New link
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
                    Cancel link
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                size="sm"
                className="self-start"
                disabled={busy || !label.trim()}
                onClick={() => void action(invite)}
              >
                Create pairing link
              </Button>
            )}
          </div>
        )}
        {devices.length === 0 ? (
          <SettingsRow
            title="No paired devices"
            description={
              manage
                ? remoteReady
                  ? "Pair your phone or another computer on your tailnet."
                  : "Turn on Tailscale HTTPS, then pair your other devices."
                : "Pair and revoke devices from Tot on the host computer."
            }
          />
        ) : (
          devices.map((device) => (
            <SettingsRow
              key={device.deviceId}
              title={device.deviceLabel}
              description={
                device.expiresAt < now
                  ? "Expired"
                  : device.scopes.length === 1
                    ? "Read only"
                    : "Chat and control"
              }
              control={
                manage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await post("/api/machines/revoke", { deviceId: device.deviceId });
                        await load();
                      })
                    }
                  >
                    Revoke
                  </Button>
                )
              }
            />
          ))
        )}
      </SettingsSection>

      <SettingsSection title="Other Tot hosts" icon={<MonitorIcon />}>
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
    </div>
  );
}
