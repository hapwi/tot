import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getJson, post } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  PlusIcon,
  ServerIcon,
  XIcon,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { cn } from "@/lib/utils";
import type { TotHostLinkView } from "../../../src/shared/host-links";

type View = { origin: string; hosts: TotHostLinkView[] };

const READ_ONLY = "Linking Tot hosts needs a device with chat and control.";

const hostOf = (endpoint: string) => {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
};

/** What a linked host lets you do from here, by grant. Starting jobs there is not offered. */
const ABILITIES = [
  { label: "See projects, threads and questions", note: "Read or control access", ok: true },
  { label: "Answer questions and organize threads", note: "Control access only", ok: true },
  { label: "Start new jobs on that host", note: "Not supported yet", ok: false },
] as const;

function linkedHostStatus(host: TotHostLinkView) {
  if (!host.available) return { text: "Pair again", tone: "warn" as const };
  return host.control
    ? { text: "Control", tone: "ok" as const }
    : { text: "Read only", tone: "ok" as const };
}

function expiry(expiresAt: number | null, now: number) {
  if (expiresAt === null) return null;
  const days = Math.round((expiresAt - now) / 86_400_000);
  if (expiresAt <= now) return "Access expired";
  if (days < 1) return "Access ends today";
  return `Access ends in ${days} day${days === 1 ? "" : "s"}`;
}

function Ability({ ok, children, note }: { ok: boolean; children: ReactNode; note: string }) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full",
          ok ? "bg-(--tot-settled)/15 text-(--tot-settled)" : "bg-muted text-muted-foreground",
        )}
      >
        {ok ? <CheckIcon className="size-3" /> : <XIcon className="size-3" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className={cn("text-xs", !ok && "text-muted-foreground")}>{children}</span>
        <span className="text-ui-2xs text-muted-foreground">{note}</span>
      </span>
    </li>
  );
}

export function TotHostLinksSettings({
  manage,
  onError,
}: {
  manage: boolean;
  onError: (message: string) => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now] = useState(Date.now);
  const load = useCallback(async () => {
    const epoch = machineEpoch();
    try {
      const next = await getJson<View>("/api/host-links");
      if (epoch === machineEpoch()) setView(next);
    } catch (error) {
      if (epoch === machineEpoch())
        onError(error instanceof Error ? error.message : "Could not read Tot host links.");
    }
    // Error reporting does not own the request lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void load();
    return subscribeMachines(() => {
      setView(null);
      setLink("");
      setBusy(false);
      setRemoving(null);
      void load();
    });
  }, [load]);
  async function change(path: string, input: Record<string, string>) {
    if (busy || !manage) return;
    const epoch = machineEpoch();
    setBusy(true);
    try {
      const next = await post<View>(path, input);
      if (epoch !== machineEpoch()) return;
      setView(next);
      setLink("");
      setRemoving(null);
    } catch (error) {
      if (epoch === machineEpoch())
        onError(error instanceof Error ? error.message : "The Tot host did not answer.");
    } finally {
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (epoch === machineEpoch()) setBusy(false);
    }
  }
  async function copyOrigin(origin: string) {
    try {
      await navigator.clipboard.writeText(origin);
      setCopied(true);
    } catch {
      onError("Copy is unavailable here. Select and copy the address in the field.");
    }
  }
  const hosts = view?.hosts ?? [];
  return (
    <SettingsSection
      title="Linked Tot hosts"
      description="Other Tot hosts you can follow and answer from here. Each one runs its own work."
    >
      <div className="px-4 py-4">
        <ul className="grid gap-3 sm:grid-cols-3" aria-label="What a linked host allows">
          {ABILITIES.map((ability) => (
            <Ability key={ability.label} ok={ability.ok} note={ability.note}>
              {ability.label}
            </Ability>
          ))}
        </ul>
      </div>
      {view && !hosts.length && (
        <SettingsRow
          title="No linked hosts"
          description="Link another Tot to see its projects and questions alongside this one."
        />
      )}
      {hosts.map((host) => {
        const state = linkedHostStatus(host);
        const confirming = removing === host.id;
        return (
          <SettingsRow
            key={host.id}
            title={
              <span className="flex min-w-0 items-center gap-3">
                <span className="tot-card-tile size-8">
                  <ServerIcon className="size-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{host.label}</span>
                    <Badge variant={state.tone === "ok" ? "secondary" : "outline"}>
                      {state.text}
                    </Badge>
                  </span>
                  <span className="truncate text-xs font-normal text-muted-foreground">
                    {[hostOf(host.endpoint), expiry(host.expiresAt, now)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </span>
            }
            control={
              confirming ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void change("/api/host-links/remove", { id: host.id })}
                  >
                    Remove
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  disabled={busy || !manage}
                  title={manage ? undefined : READ_ONLY}
                  onClick={() => setRemoving(host.id)}
                >
                  Remove…
                </Button>
              )
            }
          >
            {confirming && (
              <p className="text-xs text-muted-foreground">
                Tot forgets its access to {host.label}. That host and its work are unchanged.
              </p>
            )}
          </SettingsRow>
        );
      })}
      {view && (
        <Collapsible className="group/link px-4 py-3">
          <CollapsibleTrigger
            disabled={!manage}
            title={manage ? undefined : READ_ONLY}
            className="focus-ring flex w-full items-center gap-2 rounded-sm text-sm font-medium disabled:opacity-60"
          >
            <PlusIcon className="size-4 text-muted-foreground" />
            Link another Tot host
            <ChevronRightIcon className="ml-auto size-4 text-muted-foreground transition-transform group-data-[state=open]/link:rotate-90 motion-reduce:transition-none" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="mt-4 flex flex-col gap-4">
              <li className="flex gap-3">
                <Step n={1} />
                <Field className="min-w-0 flex-1 gap-1.5">
                  <FieldLabel htmlFor="tot-host-link-origin">
                    On the other Tot, create a pairing link for this address
                  </FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      id="tot-host-link-origin"
                      readOnly
                      value={view.origin}
                      className="font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      aria-label="Copy this host's address"
                      onClick={() => void copyOrigin(view.origin)}
                    >
                      {copied ? <CheckIcon /> : <CopyIcon />}
                    </Button>
                  </div>
                  <FieldDescription>
                    There: Settings → Host &amp; devices → Pair a device → Pairing a separate web
                    client. Choose Chat and control to answer from here, or Read only to follow.
                  </FieldDescription>
                </Field>
              </li>
              <li className="flex gap-3">
                <Step n={2} />
                <form
                  className="flex min-w-0 flex-1 flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void change("/api/host-links/connect", { link });
                  }}
                >
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="tot-host-link-invitation">
                      Paste the pairing link
                    </FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        id="tot-host-link-invitation"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={link}
                        maxLength={8192}
                        disabled={busy}
                        onChange={(event) => setLink(event.target.value)}
                        required
                      />
                      <Button type="submit" disabled={busy || !link || !manage}>
                        Link
                      </Button>
                    </div>
                    <FieldDescription>Tot uses it once and stores only the grant.</FieldDescription>
                  </Field>
                </form>
              </li>
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
    </SettingsSection>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-ui-2xs font-medium text-muted-foreground">
      {n}
    </span>
  );
}
