import { useCallback, useEffect, useState } from "react";
import { getJson, post } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import type { TotHostLinkView } from "../../../src/shared/host-links";

export function TotHostLinksSettings({
  manage,
  onError,
}: {
  manage: boolean;
  onError: (message: string) => void;
}) {
  const [view, setView] = useState<{ origin: string; hosts: TotHostLinkView[] } | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const epoch = machineEpoch();
    try {
      const next = await getJson<{ origin: string; hosts: TotHostLinkView[] }>("/api/host-links");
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
      void load();
    });
  }, [load]);
  async function change(path: string, input: Record<string, string>) {
    if (busy || !manage) return;
    const epoch = machineEpoch();
    setBusy(true);
    try {
      const next = await post<{ origin: string; hosts: TotHostLinkView[] }>(path, input);
      if (epoch !== machineEpoch()) return;
      setView(next);
      setLink("");
    } catch (error) {
      if (epoch === machineEpoch())
        onError(error instanceof Error ? error.message : "The Tot host did not answer.");
    } finally {
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (epoch === machineEpoch()) setBusy(false);
    }
  }
  return (
    <SettingsSection title="Linked Tot hosts">
      <SettingsRow
        title="Connect another Tot"
        description="Share project status and questions between hosts. Starting jobs on a linked host is not supported yet."
      />
      {view?.hosts.map((host) => (
        <SettingsRow
          key={host.id}
          title={host.label}
          description={`${host.endpoint} · ${host.available ? (host.control ? "Control access" : "Read access") : "Pair again"}`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !manage}
              onClick={() => void change("/api/host-links/remove", { id: host.id })}
            >
              Remove access
            </Button>
          }
        />
      ))}
      {manage && view && (
        <details className="px-4 py-4">
          <summary className="cursor-pointer text-sm font-medium">Link another Tot host</summary>
          <form
            className="mt-4 flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void change("/api/host-links/connect", { link });
            }}
          >
            <Field>
              <FieldLabel htmlFor="tot-host-link-origin">This host's address</FieldLabel>
              <Input id="tot-host-link-origin" readOnly value={view.origin} />
              <FieldDescription>
                On the other Tot, open Host &amp; devices and create a pairing invitation for this
                address. Paste that link below.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="tot-host-link-invitation">Host pairing link</FieldLabel>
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
            </Field>
            <Button type="submit" className="self-start" variant="outline" disabled={busy || !link}>
              Link Tot host
            </Button>
          </form>
        </details>
      )}
    </SettingsSection>
  );
}
