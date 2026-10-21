import { useEffect, useEffectEvent, useState } from "react";
import { getJson, post } from "@/lib/api";
import { MachineControls } from "@/components/machines";
import { useClientVersion } from "@/hooks/use-client-version";
import { useStoreSelector } from "@/state/selectors";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

type Host = {
  instanceId: string;
  host: {
    name: string;
    platform: string;
    endpoint: string;
    canManageDevices: boolean;
    version?: string;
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
  const clientVersion = useClientVersion();
  const hostVersion = useStoreSelector((state) => state.meta?.service?.version);
  const [data, setData] = useState<Host | null>(null);
  const [targetOrigin, setTargetOrigin] = useState(location.origin);
  const [label, setLabel] = useState("My computer");
  const [access, setAccess] = useState("control");
  const [busy, setBusy] = useState(false);
  const refresh = () => getJson<Host>("/api/machines").then(setData);
  const loadFailed = useEffectEvent((error: Error) => onError(error.message));
  useEffect(() => {
    void getJson<Host>("/api/machines")
      .then((value) => {
        setData(value);
        setTargetOrigin(value.host.endpoint);
      })
      .catch(loadFailed);
  }, []);
  async function invite() {
    setBusy(true);
    try {
      const invitation = await post("/api/machines/invite", {
        origin: targetOrigin,
        label,
        access,
      });
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(invitation)], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "tot-connection.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The host did not create an invitation.");
    } finally {
      setBusy(false);
    }
  }
  async function revoke(deviceId: string) {
    setBusy(true);
    try {
      await post("/api/machines/revoke", { deviceId });
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The host did not confirm revocation.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <FieldSet>
      <FieldLegend variant="label">Your Tot host</FieldLegend>
      <FieldDescription>
        Tot Chat runs on your selected host. Project workers run in your separately connected T3
        instance. Your other devices share this host's conversation, provider setup and T3
        authorization.
      </FieldDescription>
      {data && (
        <>
          <p className="text-sm font-medium">
            {data.host.name} · {data.host.platform}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{clientVersion.label} version</dt>
            <dd className="font-mono">{clientVersion.version ?? "Unavailable"}</dd>
            <dt className="text-muted-foreground">Connected host version</dt>
            <dd className="font-mono">{hostVersion ?? data.host.version ?? "Unavailable"}</dd>
          </dl>
          <Field>
            <FieldLabel>Remote address</FieldLabel>
            <Input readOnly value={data.host.endpoint} onFocus={(event) => event.target.select()} />
            <FieldDescription>
              Connect the other device to your private network, then import a one-time invitation in
              its Tot app or browser. A loopback address requires private HTTPS access before
              another device can connect. Tot does not publish this host to the internet.
            </FieldDescription>
          </Field>
          <p className="break-all text-xs text-muted-foreground">Tot instance {data.instanceId}</p>
          {data.devices.length > 0 && (
            <Field>
              <FieldLabel>Paired clients</FieldLabel>
              {data.devices.map((device) => (
                <div
                  key={device.deviceId}
                  className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"
                >
                  <span>
                    {device.deviceLabel} ·{" "}
                    {device.revokedAt
                      ? "Revoked"
                      : device.expiresAt < Date.now()
                        ? "Expired"
                        : device.scopes.length === 1
                          ? "Read only"
                          : "Control"}
                  </span>
                  {data.host.canManageDevices && !device.revokedAt && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void revoke(device.deviceId)}
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              ))}
            </Field>
          )}
          {data.host.canManageDevices && (
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="outline">
                  Pair a separate web client
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3 pt-3">
                <FieldDescription>
                  For a separately hosted Tot web client, approve its exact website origin here.
                  Download the private one-use file, then choose it on that client within five
                  minutes. Never paste it into chat. Direct access through the private host address
                  above already uses this host.
                </FieldDescription>
                <Field>
                  <FieldLabel htmlFor="tot-client-origin">Client website origin</FieldLabel>
                  <Input
                    id="tot-client-origin"
                    value={targetOrigin}
                    onChange={(event) => setTargetOrigin(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tot-client-label">Computer name</FieldLabel>
                  <Input
                    id="tot-client-label"
                    value={label}
                    maxLength={64}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="tot-client-access">Access</FieldLabel>
                  <select
                    id="tot-client-access"
                    aria-label="Access"
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={access}
                    onChange={(event) => setAccess(event.target.value)}
                  >
                    <option value="control">Chat and control</option>
                    <option value="read">Read only</option>
                  </select>
                </Field>
                <Button size="sm" disabled={busy || !label.trim()} onClick={() => void invite()}>
                  Download private connection file
                </Button>
              </CollapsibleContent>
            </Collapsible>
          )}
        </>
      )}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost">
            Connect this client to another host
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          <MachineControls />
        </CollapsibleContent>
      </Collapsible>
    </FieldSet>
  );
}
