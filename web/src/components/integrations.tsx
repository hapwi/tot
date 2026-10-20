import { currentMachine } from "@/lib/machines";
import { useState } from "react";
import { ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";

import { post } from "@/lib/api";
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

const integrations = [
  { label: "Codex", driver: "codex" },
  { label: "Claude", driver: "claudeAgent" },
  { label: "Grok", driver: "grok" },
  { label: "Cursor", driver: "cursor" },
];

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
    "http://127.0.0.1:3773"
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
          <FieldLabel htmlFor="t3-endpoint">T3 Code server</FieldLabel>
          <Input
            id="t3-endpoint"
            type="url"
            required
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
          <FieldDescription>
            This saves one project-worker connection on your Tot host for all authorized clients.
            Authorize access on T3's own screen. Tot Chat's provider setup stays on the Tot host. No
            credentials go into chat.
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

/** The welcome's one action. The server address stays visible but secondary until it needs attention. */
export function WelcomeConnect({
  state,
  onError,
}: {
  state: Meta;
  onError: (message: string) => void;
}) {
  const { endpoint, setEndpoint, pending, connect } = useT3Connect(state, onError);
  const [editing, setEditing] = useState(false);
  // A phone or another computer resolves loopback to itself, never to the machine running Tot.
  const otherDevice = !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const loopback = otherDevice ? loopbackHost(endpoint) : null;
  const showField = editing || Boolean(loopback);
  return (
    <form onSubmit={connect} className="flex w-full flex-col gap-3">
      {showField && (
        <Field>
          <FieldLabel htmlFor="t3-endpoint">T3 Code server</FieldLabel>
          <Input
            id="t3-endpoint"
            type="url"
            required
            autoFocus={editing}
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
          {loopback && (
            <FieldDescription>
              On this device, {loopback} is the device itself, not the computer running Tot. Approve
              from that computer, or use its private T3 address.
            </FieldDescription>
          )}
        </Field>
      )}
      <Button
        type="submit"
        size="lg"
        disabled={pending}
        className="h-11 w-full rounded-xl text-[0.95rem] sm:w-auto sm:self-start sm:px-5"
      >
        {pending && <Spinner data-icon="inline-start" />}
        {state.connection ? "Reconnect with T3 Code" : "Connect with T3 Code"}
        {!pending && <ArrowUpRightIcon data-icon="inline-end" />}
      </Button>
      <p className="text-xs/relaxed text-pretty text-muted-foreground">
        You’ll approve access on T3’s own screen. Choose approval-required access so I can work in
        your projects. Never paste passwords or keys into chat.
      </p>
      {!showField && (
        <p className="-mt-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="truncate">T3 server {endpoint}</span>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-1 text-xs"
            aria-label="Change T3 Code server"
            onClick={() => setEditing(true)}
          >
            Change
          </Button>
        </p>
      )}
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
