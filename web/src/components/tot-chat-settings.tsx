import { useEffect, useState } from "react";
import { getJson, post, type TotChatSetup } from "@/lib/api";
import { useMeta } from "@/state/selectors";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";

export function TotChatSettings({
  onError,
  refresh,
}: {
  onError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const meta = useMeta();
  const [status, setStatus] = useState<TotChatSetup | null>(null);
  const [credential, setCredential] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getJson<TotChatSetup>("/api/chat/status")
      .then(setStatus)
      .catch((error) => onError(error.message));
  }, [meta.coordinator?.backend, meta.coordinator?.handoff?.phase, onError]);
  async function action(path: string) {
    setBusy(true);
    try {
      await post(`/api/chat/${path}`, { epoch: status?.migration?.epoch });
      setStatus(await getJson<TotChatSetup>("/api/chat/status"));
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Tot Chat setup could not continue.");
    } finally {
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
  return (
    <FieldSet>
      <FieldLegend variant="label">Tot Chat</FieldLegend>
      <FieldDescription>
        Your Tot Bot has its own T3 chat backend, provider session and streaming. T3 Code connects
        separately for projects. Other devices use this same Tot service over your private HTTPS
        connection.
      </FieldDescription>
      <p className="text-sm">
        {meta.coordinator?.backend === "tot-t3"
          ? "Tot Chat owns this conversation."
          : migration
            ? `Conversation migration: ${migration.phase}`
            : "Existing conversation retained until the new backend is ready."}
      </p>
      {status?.chat.runtime && (
        <p className="text-xs text-muted-foreground">
          Chat environment: {status.chat.runtime.environmentId}
        </p>
      )}
      <FieldDescription>
        Set up and authenticate providers once on the Tot Linux host using their supported login
        flows. Connecting project T3 alone cannot provision Tot's independent runtime or export
        remote provider credentials. Every authorized client uses this host's provider session and
        model catalog.
      </FieldDescription>
      {meta.coordinator?.catalog?.hostSetupNotice && (
        <FieldDescription>{meta.coordinator.catalog.hostSetupNotice}</FieldDescription>
      )}
      <FieldDescription>
        Tot coordinates projects through the connected T3 Code instance. Its own Codex session has
        shell and native workers disabled and read-only file access. Project workers retain their
        separately authorized access mode.
      </FieldDescription>
      {status?.chat.providerAccess
        ?.filter((provider) => provider.enabled)
        .map((provider) => (
          <p key={provider.instanceId} className="text-xs text-muted-foreground">
            {provider.name} ·{" "}
            {provider.version ?? (provider.installed ? "Installed" : "Not installed")} ·{" "}
            {provider.auth}
          </p>
        ))}
      <div className="flex flex-wrap gap-2">
        {!status?.chat.runtime && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void action("setup")}>
            Set up Tot Chat
          </Button>
        )}
        {status?.chat.runtime && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void action("catalog")}
          >
            Refresh chat models
          </Button>
        )}
        {meta.coordinator?.backend !== "tot-t3" &&
          status?.chat.selection &&
          (!migration || migration.phase === "cancelled") && (
            <Button size="sm" disabled={busy} onClick={() => void action("prepare")}>
              Prepare conversation migration
            </Button>
          )}
        {migration?.phase === "prepared" && (
          <Button size="sm" disabled={busy} onClick={() => void action("request-acknowledgement")}>
            Request source handoff
          </Button>
        )}
        {migration && ["acknowledged", "activation-blocked"].includes(migration.phase) && (
          <Button size="sm" disabled={busy} onClick={() => void action("activate")}>
            Use Tot Chat
          </Button>
        )}
        {migration &&
          ["prepared", "acknowledged", "activation-blocked"].includes(migration.phase) && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action("cancel")}>
              Cancel migration
            </Button>
          )}
      </div>
      {migration?.phase === "prepared" && migration.userRequestedAt && (
        <FieldDescription>
          The exact source owner must acknowledge this epoch and finish accepted work. Your original
          conversation remains intact; no messages are duplicated to obtain consent.
        </FieldDescription>
      )}
      {meta.coordinator?.backend === "tot-t3" && (
        <>
          <FieldDescription>
            {meta.coordinator.workerStream?.authenticated
              ? "Worker events use their separately authorized normal-T3 connection."
              : "Worker event streaming is disconnected. Chat remains available. Enter a normal-T3 read-only pairing credential privately below."}
          </FieldDescription>
          {!meta.coordinator.workerStream?.authenticated && (
            <>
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
                Connect worker events
              </Button>
            </>
          )}
          {meta.coordinator.session?.state === "unverified" && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void coordinatorAction("reconcile", { sessionId: meta.coordinator?.session?.id })
              }
            >
              Reconcile chat session
            </Button>
          )}
          {meta.coordinator.pending.map((request) => (
            <div key={request.key} className="flex flex-col gap-2">
              <p className="text-sm">{request.summary}</p>
              {!request.live && (
                <p className="text-xs text-muted-foreground">
                  Reconcile this exact decision before responding.
                </p>
              )}
              {request.kind === "question" ? (
                <>
                  {request.questions?.map((question) => (
                    <label className="text-sm" key={question.id}>
                      {question.question}
                      <Input
                        value={answers[`${request.key}:${question.id}`] ?? ""}
                        onChange={(event) =>
                          setAnswers({
                            ...answers,
                            [`${request.key}:${question.id}`]: event.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
                  <Button
                    size="sm"
                    disabled={busy || !request.live || request.status !== "pending"}
                    onClick={() =>
                      void coordinatorAction("answer", {
                        key: request.key,
                        answers: Object.fromEntries(
                          request.questions?.map((question) => [
                            question.id,
                            { answers: [answers[`${request.key}:${question.id}`] ?? ""] },
                          ]) ?? [],
                        ),
                      })
                    }
                  >
                    Answer
                  </Button>
                </>
              ) : (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={busy || !request.live || request.status !== "pending"}
                    onClick={() =>
                      void coordinatorAction("answer", { key: request.key, decision: "accept" })
                    }
                  >
                    Approve once
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !request.live || request.status !== "pending"}
                    onClick={() =>
                      void coordinatorAction("answer", { key: request.key, decision: "decline" })
                    }
                  >
                    Decline
                  </Button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {(migration?.error || status?.chat.error) && (
        <p role="status" className="text-sm text-destructive">
          {migration?.error || status?.chat.error}
        </p>
      )}
    </FieldSet>
  );
}
