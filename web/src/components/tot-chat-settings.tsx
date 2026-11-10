import { useEffect, useState } from "react";
import {} from "@/components/icons";
import { post, type CoordinatorStatus, type TotChatSetup } from "@/lib/api";
import { loadSetting, settingsSources, useSetting } from "@/lib/settings-data";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { useMeta } from "@/state/selectors";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

type CoordinatorAction = (path: string, input: unknown) => Promise<void>;

function MigrationActions({
  status,
  ownsConversation,
  busy,
  action,
}: {
  status: TotChatSetup | null;
  ownsConversation: boolean;
  busy: boolean;
  action: (path: string) => Promise<void>;
}) {
  const migration = status?.migration;
  const phase = migration?.phase;
  return (
    <div className="flex flex-wrap gap-2">
      {status?.chat.runtime ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void action("catalog")}>
          Refresh models
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void action("setup")}>
          Set up Tot Chat
        </Button>
      )}
      {!ownsConversation && status?.chat.selection && (!migration || phase === "cancelled") && (
        <Button size="sm" disabled={busy} onClick={() => void action("prepare")}>
          Prepare conversation migration
        </Button>
      )}
      {phase === "prepared" && (
        <Button size="sm" disabled={busy} onClick={() => void action("request-acknowledgement")}>
          Request source handoff
        </Button>
      )}
      {(phase === "acknowledged" || phase === "activation-blocked") && (
        <Button size="sm" disabled={busy} onClick={() => void action("activate")}>
          Use Tot Chat
        </Button>
      )}
      {(phase === "prepared" || phase === "acknowledged" || phase === "activation-blocked") && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action("cancel")}>
          Cancel migration
        </Button>
      )}
      {ownsConversation && phase === "active" && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || status?.chat.session?.state !== "idle"}
          onClick={() => void action("pause")}
        >
          Pause Tot
        </Button>
      )}
      {(phase === "paused" || phase === "resuming") && (
        <Button size="sm" disabled={busy} onClick={() => void action("resume")}>
          {phase === "resuming" ? "Retry resume" : "Resume Tot"}
        </Button>
      )}
    </div>
  );
}

function CoordinatorControls({
  coordinator,
  busy,
  coordinatorAction,
}: {
  coordinator: CoordinatorStatus;
  busy: boolean;
  coordinatorAction: CoordinatorAction;
}) {
  const [credential, setCredential] = useState("");
  const authenticated = coordinator.workerStream?.authenticated;
  return (
    <>
      {!authenticated && (
        <SettingsRow
          title="Worker events"
          description="Disconnected. Chat still works. Paste a read-only T3 pairing credential."
        >
          <div className="flex gap-2">
            <Input
              aria-label="Normal T3 worker event pairing credential"
              type="password"
              autoComplete="off"
              value={credential}
              onChange={(event) => setCredential(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !credential}
              onClick={() => {
                const value = credential;
                setCredential("");
                void coordinatorAction("worker-stream", { credential: value });
              }}
            >
              Connect
            </Button>
          </div>
        </SettingsRow>
      )}
      {coordinator.session?.state === "unverified" && (
        <SettingsRow
          title="Chat session"
          description="Needs reconciling before it can continue."
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void coordinatorAction("reconcile", { sessionId: coordinator.session?.id })
              }
            >
              Reconcile
            </Button>
          }
        />
      )}
    </>
  );
}

function ownershipText(
  ownsConversation: boolean,
  migration: TotChatSetup["migration"] | undefined,
) {
  if (migration?.phase === "paused")
    return "Paused. Your conversation and queued messages are retained.";
  if (migration?.phase === "resuming") return "Resuming your conversation.";
  if (ownsConversation) return "Running on Tot Chat.";
  return migration
    ? `Conversation migration: ${migration.phase}`
    : "Kept on the previous backend until Tot Chat is ready.";
}

/** Tot's own chat backend: who owns the conversation, provider sign-in, and repair actions. */
export function TotChatSettings({
  onError,
  refresh,
}: {
  onError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const meta = useMeta();
  const status =
    useSetting<TotChatSetup>(settingsSources.chat, (error) => onError(error.message)) ?? null;
  const [busy, setBusy] = useState(false);
  const phase = meta.coordinator?.handoff?.phase;
  useEffect(() => {
    void loadSetting(settingsSources.chat).catch(() => {});
  }, [meta.coordinator?.backend, phase]);
  async function action(path: string) {
    setBusy(true);
    try {
      await post(`/api/chat/${path}`, {
        epoch: status?.migration?.epoch,
        pauseId: status?.migration?.pauseId,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Tot Chat setup could not continue.");
    } finally {
      await Promise.allSettled([loadSetting(settingsSources.chat), refresh()]);
      setBusy(false);
    }
  }
  async function coordinatorAction(path: string, input: unknown) {
    setBusy(true);
    try {
      await post(`/api/coordinator/${path}`, input);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The provider operation did not complete.");
    } finally {
      setBusy(false);
    }
  }
  const migration = status?.migration;
  const coordinator = meta.coordinator;
  const ownsConversation = coordinator?.backend === "tot-t3";
  const failure = migration?.error || status?.chat.error;
  return (
    <SettingsSection title="Tot Chat">
      <SettingsRow
        title="Conversation"
        description={
          <>
            {ownershipText(ownsConversation, migration)}
            {failure && <span className="block text-destructive">{failure}</span>}
            {coordinator?.catalog?.hostSetupNotice && (
              <span className="block">{coordinator.catalog.hostSetupNotice}</span>
            )}
          </>
        }
        control={
          <MigrationActions
            status={status}
            ownsConversation={ownsConversation}
            busy={busy}
            action={action}
          />
        }
      />
      {ownsConversation && coordinator && (
        <CoordinatorControls
          coordinator={coordinator}
          busy={busy}
          coordinatorAction={coordinatorAction}
        />
      )}
    </SettingsSection>
  );
}
