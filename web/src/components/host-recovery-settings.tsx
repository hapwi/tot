import { useEffect, useId, useRef, useState } from "react";
import { getJson, post } from "@/lib/api";
import { machineEpoch } from "@/lib/machines";
import { SettingsRow } from "@/components/settings-layout";
import { Switch } from "@/components/ui/switch";

type Policy = { instanceId: string; available: boolean; enabled: boolean; pausedProjects: number };

/** The native policy is shared by the host and its controllers, never a client-only preference. */
export function HostRecoverySettings({
  instanceId,
  active,
  updating,
  manage,
}: {
  instanceId: string;
  active: boolean;
  updating: boolean;
  manage: boolean;
}) {
  const id = useId();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false),
    revision = useRef(0);
  // Responses are gated by abort, revision, host epoch and instance identity below.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController(),
      epoch = machineEpoch();
    const load = async () => {
      if (writing.current) return;
      const current = ++revision.current;
      try {
        const next = await getJson<Policy>("/api/host-app-update-policy", {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
          cache: "no-store",
        });
        if (
          abort.signal.aborted ||
          current !== revision.current ||
          machineEpoch() !== epoch ||
          next.instanceId !== instanceId
        )
          return;
        setPolicy(next);
        setError(null);
      } catch (error) {
        if (!abort.signal.aborted && current === revision.current && machineEpoch() === epoch)
          setError(
            error instanceof Error ? error.message : "Cannot read thread recovery settings.",
          );
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => {
      abort.abort();
      window.removeEventListener("focus", load);
    };
  }, [active, instanceId]);
  const change = async (enabled: boolean) => {
    if (writing.current || updating || !policy?.available) return;
    const epoch = machineEpoch();
    writing.current = true;
    revision.current++;
    setSaving(true);
    try {
      const next = await post<Policy>(
        "/api/host-app-update-policy",
        { instanceId, enabled },
        AbortSignal.timeout(15000),
      );
      if (machineEpoch() !== epoch || next.instanceId !== instanceId) return;
      setPolicy(next);
      setError(null);
    } catch (error) {
      if (machineEpoch() === epoch)
        setError(error instanceof Error ? error.message : "Cannot save thread recovery settings.");
    } finally {
      writing.current = false;
      // This finally resets only its own host; a newer host owns its loading state.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (machineEpoch() === epoch) setSaving(false);
    }
  };
  return (
    <SettingsRow
      title={<label htmlFor={id}>Resume working threads after updates</label>}
      description={
        <>
          <span className="block">
            {!policy
              ? error
                ? "Thread recovery settings are unavailable on this host."
                : "Reading this host's thread recovery setting…"
              : policy.enabled
                ? "Save eligible work before restarting, then resume it automatically. Stops and pending decisions stay in place."
                : "When off, active threads must finish before Tot can update."}
          </span>
          {Boolean(policy?.pausedProjects) && (
            <span className="block">
              {policy!.pausedProjects}{" "}
              {policy!.pausedProjects === 1 ? "project has" : "projects have"} automatic
              continuation turned off. Those settings are preserved.
            </span>
          )}
          {error && (
            <span className="block" role="alert">
              {error}
            </span>
          )}
        </>
      }
      control={
        manage && (
          <Switch
            id={id}
            checked={policy?.enabled ?? false}
            disabled={!policy?.available || policy.instanceId !== instanceId || saving || updating}
            onCheckedChange={(enabled) => void change(enabled)}
          />
        )
      }
    />
  );
}
