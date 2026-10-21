import { useEffect, useEffectEvent, useState } from "react";
import { CopyIcon, RefreshCwIcon } from "lucide-react";
import { getJson, post } from "@/lib/api";
import { pairingLink } from "../../../desktop/pairing-link";
import type { PairingInvitation } from "../../../src/shared/pairing";
import type { PrivateNetworkStatus } from "../../../src/private-network";
import { MachineControls } from "@/components/machines";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

type Host = {
  instanceId: string;
  host: {
    name: string;
    platform: string;
    endpoint: string;
    canManageDevices: boolean;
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
  const [data, setData] = useState<Host | null>(null);
  const [label, setLabel] = useState("My device");
  const [access, setAccess] = useState("control");
  const [clientOrigin, setClientOrigin] = useState("");
  const [port, setPort] = useState("8443");
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState<PairingInvitation | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const load = async () => {
    const value = await getJson<Host>("/api/machines");
    setData(value);
    if (value.host.network) setPort(String(value.host.network.port));
  };
  const loadFailed = useEffectEvent((error: Error) => onError(error.message));
  useEffect(() => {
    let active = true;
    void getJson<Host>("/api/machines")
      .then((value) => {
        if (!active) return;
        setData(value);
        if (value.host.network) setPort(String(value.host.network.port));
      })
      .catch(loadFailed);
    return () => {
      active = false;
    };
  }, []);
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
  return (
    <div className="flex flex-col gap-6">
      <FieldSet className="gap-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <FieldLegend variant="label">Tot host</FieldLegend>
            <p className="text-sm text-muted-foreground">
              {data ? data.host.name : "Loading host…"}
            </p>
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh connections"
            disabled={busy}
            onClick={() => void action(load)}
          >
            <RefreshCwIcon />
          </Button>
        </div>
        <FieldDescription>
          Your devices share this host’s conversation and T3 Code connection.
        </FieldDescription>
        {data && (
          <Field>
            <FieldLabel htmlFor="tot-host-address">Host address</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="tot-host-address"
                readOnly
                value={data.host.endpoint}
                onFocus={(event) => event.target.select()}
              />
              <Button
                size="icon"
                variant="outline"
                aria-label={copied === "address" ? "Address copied" : "Copy host address"}
                onClick={() => void copy(data.host.endpoint, "address")}
              >
                <CopyIcon />
              </Button>
            </div>
          </Field>
        )}
      </FieldSet>
      {data?.host.canManageDevices && (
        <FieldSet className="gap-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="tot-tailscale">Tailscale access</FieldLabel>
              <FieldDescription>Private HTTPS for your other devices.</FieldDescription>
            </div>
            <Switch
              id="tot-tailscale"
              checked={network?.enabled ?? false}
              disabled={busy || !network?.available || data.host.networkManaged}
              onCheckedChange={(enabled) =>
                void action(async () => {
                  await post("/api/machines/network", { enabled, port: Number(port) });
                  setInvitation(null);
                  await load();
                })
              }
            />
          </div>
          {data.host.networkManaged && (
            <FieldDescription>
              Managed by this host’s existing network configuration.
            </FieldDescription>
          )}
          {network?.error && <p className="text-xs text-muted-foreground">{network.error}</p>}
          {!remoteReady && !network?.enabled && (
            <FieldDescription>
              Enable this on the host, then create a pairing link below. Being signed in to
              Tailscale alone does not expose Tot.
            </FieldDescription>
          )}
          {network?.available && !network.enabled && (
            <Field>
              <FieldLabel htmlFor="tot-tailscale-port">HTTPS port</FieldLabel>
              <Input
                id="tot-tailscale-port"
                type="number"
                min={1}
                max={65535}
                value={port}
                disabled={busy}
                onChange={(event) => setPort(event.target.value)}
                className="w-28"
              />
              <FieldDescription>
                8443 keeps Tot separate from T3 Code’s HTTPS port.
              </FieldDescription>
            </Field>
          )}
        </FieldSet>
      )}
      <Separator />
      <FieldSet className="gap-3">
        <FieldLegend variant="label">Devices</FieldLegend>
        {devices.length === 0 && <FieldDescription>No paired devices yet.</FieldDescription>}
        {devices.map((device) => (
          <div
            key={device.deviceId}
            className="flex items-center justify-between gap-3 border-b border-border/60 py-2 last:border-0"
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{device.deviceLabel}</p>
              <p className="text-xs text-muted-foreground">
                {device.expiresAt < now
                  ? "Expired"
                  : device.scopes.length === 1
                    ? "Read only"
                    : "Chat and control"}
              </p>
            </div>
            {data?.host.canManageDevices && (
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
            )}
          </div>
        ))}
        {data?.host.canManageDevices ? (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="outline" disabled={!remoteReady}>
                Pair a device
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-4 pt-4">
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
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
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
              <Button
                size="sm"
                disabled={busy || !label.trim()}
                onClick={() => void action(invite)}
              >
                {invitation ? "Create new pairing link" : "Create pairing link"}
              </Button>
              {invitation && (
                <div className="flex flex-col gap-2 rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground" role="status">
                    {expired
                      ? "Link expired. Create a new one."
                      : "Open on your other device or paste into its Tot app. Works once; expires in five minutes."}
                  </p>
                  <Input
                    aria-label="Pairing link"
                    readOnly
                    value={link}
                    onFocus={(event) => event.target.select()}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={expired}
                      onClick={() => void copy(link, "link")}
                    >
                      <CopyIcon />
                      {copied === "link" ? "Copied" : "Copy pairing link"}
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
              )}
            </CollapsibleContent>
          </Collapsible>
        ) : (
          <FieldDescription>
            Pair and revoke devices from Tot on the host computer.
          </FieldDescription>
        )}
      </FieldSet>
      <Separator />
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost">
            Connect to another Tot host
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          <MachineControls />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
