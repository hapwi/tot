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
  return (
    <div className="flex flex-wrap gap-2">
      {migrationCommands(status, ownsConversation).map((command) => (
        <Button
          key={command.path}
          size="sm"
          variant={command.variant}
          disabled={busy || command.disabled}
          onClick={() => void action(command.path)}
        >
          {command.label}
        </Button>
      ))}
    </div>
  );
}

type MigrationCommand = {
  path: string;
  label: string;
  variant?: "outline" | "ghost";
  disabled?: boolean;
};
function migrationCommands(
  status: TotChatSetup | null,
  ownsConversation: boolean,
): MigrationCommand[] {
  const migration = status?.migration,
    phase = migration?.phase;
  const commands: MigrationCommand[] = [
    {
      path: status?.chat.runtime ? "catalog" : "setup",
      label: status?.chat.runtime ? "Refresh models" : "Set up Tot Chat",
      variant: "outline",
    },
  ];
  if (!ownsConversation && status?.chat.selection && (!migration || phase === "cancelled"))
    commands.push({ path: "prepare", label: "Prepare conversation migration" });
  if (phase === "prepared")
    commands.push({ path: "request-acknowledgement", label: "Request source handoff" });
  if (phase === "acknowledged" || phase === "activation-blocked")
    commands.push({ path: "activate", label: "Use Tot Chat" });
  if (phase === "prepared" || phase === "acknowledged" || phase === "activation-blocked")
    commands.push({ path: "cancel", label: "Cancel migration", variant: "ghost" });
  if (ownsConversation && phase === "active")
    commands.push({
      path: "pause",
      label: "Pause Tot",
      variant: "outline",
      disabled: status?.chat.session?.state !== "idle",
    });
  if (phase === "paused" || phase === "resuming")
    commands.push({ path: "resume", label: phase === "resuming" ? "Retry resume" : "Resume Tot" });
  return commands;
}

function CoordinatorControls({
  coordinator,
  usesExternalWorkerEvents,
  busy,
  coordinatorAction,
}: {
  coordinator: CoordinatorStatus;
  usesExternalWorkerEvents: boolean;
  busy: boolean;
  coordinatorAction: CoordinatorAction;
}) {
  const [credential, setCredential] = useState("");
  const authenticated = coordinator.workerStream?.authenticated;
  return (
    <>
      {usesExternalWorkerEvents && !authenticated && (
        <SettingsRow
          title="T3 Code worker events"
          description="Pair your separate T3 Code instance to read its worker events."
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
          usesExternalWorkerEvents={meta.projectExecution !== "tot" && Boolean(coordinator.workerStream)}
          busy={busy}
          coordinatorAction={coordinatorAction}
        />
      )}
    </SettingsSection>
  );
}
