import { currentMachine } from "@/lib/machines";
import { useState } from "react";
import { ArrowUpRightIcon, RefreshCwIcon } from "@/components/icons";

import { post } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Meta } from "@/state/tot-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  ItemActions,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { SettingsRow } from "@/components/settings-layout";

const integrations = [
  { label: "Codex", driver: "codex" },
  { label: "Claude", driver: "claudeAgent" },
  { label: "Grok", driver: "grok" },
  { label: "Cursor", driver: "cursor" },
];

function integrationStatus(state: Meta, driver: string) {
  const provider = state.discovery?.providers.find((p) => p.driverKind === driver);
  return {
    provider,
    badge: provider?.canRunChildTask
      ? `${provider.models.length} models`
      : provider
        ? "Unavailable"
        : "Unknown",
  };
}

/** Settings rows for the same readiness the welcome list shows. */
export function IntegrationRows({ state }: { state: Meta }) {
  return integrations.map(({ label, driver }) => {
    const { provider, badge } = integrationStatus(state, driver);
    return (
      <SettingsRow
        key={driver}
        title={label}
        description={
          provider ? provider.constraints?.join(" ") || undefined : "Not available in T3 Code"
        }
        control={
          <span
            className={cn(
              "text-xs tabular-nums",
              provider?.canRunChildTask ? "text-muted-foreground" : "text-muted-foreground/60",
            )}
          >
            {badge}
          </span>
        }
      />
    );
  });
}

// Readiness comes from T3's catalog; a local executable alone is not "ready".
export function IntegrationList({ state }: { state: Meta }) {
  return (
    <ItemGroup className="gap-1">
      {integrations.map(({ label, driver }) => {
        const provider = state.discovery?.providers.find((p) => p.driverKind === driver);
        const ready = provider?.canRunChildTask;
        const detail = [provider ? "Reported by connected T3" : "Not reported by connected T3"];
        return (
          <Item key={driver} size="sm" variant="outline">
            <ItemMedia variant="icon">
              <span className="text-xs font-semibold">{label[0]}</span>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{label}</ItemTitle>
              <ItemDescription>
                {detail.join(", ")}
                {provider?.constraints?.length ? `. ${provider.constraints.join(" ")}` : ""}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Badge variant={ready ? "default" : "outline"}>
                {ready ? `${provider!.models.length} models` : provider ? "Unavailable" : "Unknown"}
              </Badge>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  );
}

function defaultEndpoint(state: Meta) {
  const remote = !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  return (
    (remote ? state.t3PublicEndpoint : null) ??
    state.connection?.endpoint ??
    "http://127.0.0.1:3773/mcp"
  );
}

// Only T3's own approval screen grants access; Settings and the welcome share this one path.
function useT3Connect(state: Meta, onError: (message: string) => void) {
  const [endpoint, setEndpoint] = useState(() => defaultEndpoint(state));
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { url } = await post<{ url: string }>("/api/connect", { endpoint });
      setLeaving(true);
      if (currentMachine()) {
        window.open(url, "_blank", "noopener,noreferrer");
        onError("Complete approval on your Tot host, then refresh the T3 connection here.");
        setLeaving(false);
      } else location.assign(url);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not reach T3 Code.");
    } finally {
      setBusy(false);
    }
  }

  return { endpoint, setEndpoint, pending: busy || leaving, connect };
}

export function ConnectForm({
  state,
  onError,
}: {
  state: Meta;
  onError: (message: string) => void;
}) {
  const { endpoint, setEndpoint, pending, connect } = useT3Connect(state, onError);
  return (
    <form onSubmit={connect}>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="t3-endpoint">T3 Code MCP address</FieldLabel>
          <Input
            id="t3-endpoint"
            type="url"
            required
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
          <FieldDescription>
            Paste the MCP URL from your regular T3 Code instance, then approve access in T3. Saved
            once on the Tot host for all your devices.
          </FieldDescription>
        </Field>
        <Button type="submit" disabled={pending} className="self-start">
          {pending && <Spinner data-icon="inline-start" />}
          {state.connection ? "Reconnect with T3 Code" : "Connect with T3 Code"}
          {!pending && <ArrowUpRightIcon data-icon="inline-end" />}
        </Button>
      </FieldGroup>
    </form>
  );
}

function loopbackHost(endpoint: string) {
  try {
    const { hostname } = new URL(endpoint);
    return ["127.0.0.1", "localhost", "[::1]"].includes(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

/** Host onboarding explicitly configures the regular T3 instance once. */
export function WelcomeConnect({
  state,
  onError,
}: {
  state: Meta;
  onError: (message: string) => void;
}) {
  const { endpoint, setEndpoint, pending, connect } = useT3Connect(state, onError);
  const otherDevice = !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const loopback = otherDevice ? loopbackHost(endpoint) : null;
  return (
    <form onSubmit={connect} className="flex w-full flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="t3-endpoint">T3 Code MCP address</FieldLabel>
        <Input
          id="t3-endpoint"
          type="url"
          required
          value={endpoint}
          placeholder="http://127.0.0.1:3773/mcp"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setEndpoint(event.target.value)}
        />
        <FieldDescription>
          Paste the MCP URL from your regular T3 Code instance. This lets Tot control your projects
          and coding agents.
        </FieldDescription>
        {loopback && (
          <FieldDescription>
            Use T3’s private HTTPS address from this device, or finish this step on the host
            computer.
          </FieldDescription>
        )}
      </Field>
      <Button type="submit" disabled={pending} className="self-start">
        {pending && <Spinner data-icon="inline-start" />}
        {state.connection ? "Reconnect T3 Code" : "Connect T3 Code"}
        {!pending && <ArrowUpRightIcon data-icon="inline-end" />}
      </Button>
      <p className="text-xs text-muted-foreground">
        Approve access in T3. Your other devices reuse this connection.
      </p>
    </form>
  );
}

export function RefreshDiscoveryButton({
  onError,
  onDone,
  label = "Refresh from T3",
  variant = "outline",
}: {
  onError: (m: string) => void;
  onDone: () => void;
  label?: string;
  variant?: "outline" | "ghost" | "default";
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await post("/api/discover", {});
          onDone();
        } catch (e) {
          onError(e instanceof Error ? e.message : "T3 discovery failed.");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
      {label}
    </Button>
  );
}
