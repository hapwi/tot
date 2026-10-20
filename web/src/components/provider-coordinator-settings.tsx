import { useState } from "react";
import { post, type CoordinatorStatus } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

type Props = {
  status?: CoordinatorStatus | null;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
};
export function ProviderCoordinatorSettings({ status, onError, refresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [modelId, setModelId] = useState("");
  const [effort, setEffort] = useState("");
  const [tier, setTier] = useState("");
  const [access, setAccess] = useState("");
  const [credential, setCredential] = useState("");
  const [login, setLogin] = useState<{ verificationUrl: string; userCode: string } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (!status || status.backend === "tot-t3" || status.backend === "paused") return null;
  const model = status.catalog?.models.find((model) => model.id === modelId);
  const handoff = status.handoff;
  const retained = status.requestedLegacySelection;
  const retainedModel = status.catalog?.models.find((model) => model.id === retained?.modelId);
  async function action(path: string, input = {}) {
    setBusy(true);
    try {
      const result = await post<{ verificationUrl?: string; userCode?: string }>(
        `/api/coordinator/${path}`,
        input,
      );
      if (result.verificationUrl && result.userCode)
        setLogin({ verificationUrl: result.verificationUrl, userCode: result.userCode });
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Coordinator setup could not continue.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <FieldSet>
      <FieldLegend variant="label">Tot Bot coordinator</FieldLegend>
      <FieldDescription>
        Tot owns the assistant session. Normal T3 stays connected for project workers. Existing work
        keeps its exact owner until an acknowledged handoff.
      </FieldDescription>
      <p className="text-sm">
        {status.backend === "tot-provider"
          ? "Tot-owned provider session"
          : "Existing coordinator retained"}
      </p>
      <div className="flex flex-wrap gap-2">
        {status.workerStream.authenticated && !status.session?.nativeThreadId && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void action("configure", { fromWorker: true })}
          >
            Use T3's configured Codex profile
          </Button>
        )}
        {!status.config && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void action("configure")}
          >
            Use logged-in user Codex CLI
          </Button>
        )}
        {status.config && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void action("discover")}
          >
            Refresh coordinator models
          </Button>
        )}
        {status.config && status.catalog && !status.catalog.authenticated && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("login")}>
            Sign in with Codex
          </Button>
        )}
      </div>
      {login && (
        <p className="text-sm">
          Open{" "}
          <a className="underline" href={login.verificationUrl} target="_blank" rel="noreferrer">
            Codex sign-in
          </a>{" "}
          and enter {login.userCode}. Refresh coordinator models after sign-in finishes.
        </p>
      )}
      {status.requestedLegacySelection && (
        <p className="text-xs text-muted-foreground">
          Existing choice {status.requestedLegacySelection.modelId} is retained. Its provider
          instance remains distinct. Import public execution and custom-model settings with the
          separate worker read connection; no credentials are copied. A missing suggestion does not
          require signing in or choosing another model.
        </p>
      )}
      {status.catalog && !status.selection && (
        <>
          {retained?.providerId === "codex" &&
            retainedModel &&
            status.requestedOptions?.effort &&
            status.requestedOptions?.serviceTier && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void action("selection", {
                    profileId: status.catalog?.profileId,
                    modelId: retained.modelId,
                    ...status.requestedOptions,
                    runtimeMode: retained.runtimeMode,
                  })
                }
              >
                Keep saved exact model and options
              </Button>
            )}
          <FieldDescription>
            Account authentication, discovered suggestions, configured custom models and provider
            acceptance are separate. Configured capabilities may use T3's first built-in fallback;
            the provider's actual acknowledgement or error is authoritative.
          </FieldDescription>
          <Field>
            <FieldLabel htmlFor="provider-model">Coordinator model</FieldLabel>
            <select
              id="provider-model"
              aria-label="Coordinator model"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={modelId}
              onChange={(event) => {
                setModelId(event.target.value);
                setEffort("");
                setTier("");
              }}
            >
              <option value="">Choose an exact discovered or configured model</option>
              {status.catalog.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label ?? model.id}
                  {model.isCustom ? " (configured custom)" : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-effort">Reasoning effort</FieldLabel>
            <select
              id="provider-effort"
              aria-label="Reasoning effort"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={effort}
              onChange={(event) => setEffort(event.target.value)}
            >
              <option value="">Choose a configured effort</option>
              {model?.supportedReasoningEfforts?.map((option) => (
                <option key={option.reasoningEffort} value={option.reasoningEffort}>
                  {option.reasoningEffort}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-tier">Service tier</FieldLabel>
            <select
              id="provider-tier"
              aria-label="Service tier"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={tier}
              onChange={(event) => setTier(event.target.value)}
            >
              <option value="">Choose a service tier</option>
              {model?.serviceTiers?.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name ?? option.id}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-access">Coordinator access</FieldLabel>
            <select
              id="provider-access"
              aria-label="Coordinator access"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={access}
              onChange={(event) => setAccess(event.target.value)}
            >
              <option value="">Choose access within the worker grant</option>
              <option value="approval-required">Ask for approval</option>
              <option value="auto-accept-edits">Allow workspace edits</option>
              <option value="full-access">Full access</option>
            </select>
          </Field>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              !modelId ||
              Boolean(model?.supportedReasoningEfforts?.length && !effort) ||
              !tier ||
              !access
            }
            onClick={() =>
              void action("selection", {
                profileId: status.catalog?.profileId,
                modelId,
                effort: effort || undefined,
                serviceTier: tier,
                runtimeMode: access,
              })
            }
          >
            Save coordinator choice
          </Button>
          <FieldDescription>
            The saved T3 choice is preserved. Exact IDs pass through without aliases. Saving a
            choice does not confirm native provider acceptance.
          </FieldDescription>
        </>
      )}
      {status.selection && (
        <p className="text-xs text-muted-foreground">
          Saved {status.selection.modelId} · {status.selection.effort} ·{" "}
          {status.selection.serviceTier} · {status.selection.runtimeMode}.
        </p>
      )}
      <Field>
        <FieldLabel htmlFor="worker-event-credential">Worker event connection</FieldLabel>
        <FieldDescription>
          {status.workerStream.state.reason ?? `Worker events ${status.workerStream.state.phase}.`}{" "}
          Use a separate normal-T3 pairing link granting only orchestration:read. Enter its
          credential privately here.
        </FieldDescription>
        {!status.workerStream.authenticated && (
          <>
            <Input
              id="worker-event-credential"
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
                void action("worker-stream", { credential: value });
              }}
            >
              Connect worker events
            </Button>
          </>
        )}
      </Field>
      {handoff && (
        <p role="status" className="text-sm">
          Handoff {handoff.phase}.{" "}
          {handoff.phase === "awaiting-ack"
            ? "The exact old source owner must acknowledge this epoch, then finish its turn and accepted children."
            : ""}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {status.selection &&
          status.workerStream.authenticated &&
          status.backend !== "tot-provider" &&
          handoff?.phase !== "awaiting-ack" && (
            <Button size="sm" disabled={busy} onClick={() => void action("handoff/prepare")}>
              Prepare safe handoff
            </Button>
          )}
        {handoff?.phase === "awaiting-ack" && (
          <>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void action("handoff/activate", { epoch: handoff.epoch })}
            >
              Continue acknowledged handoff
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void action("handoff/cancel", { epoch: handoff.epoch })}
            >
              Cancel pending handoff
            </Button>
          </>
        )}
        {status.backend === "tot-provider" && handoff?.phase === "active" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || status.session?.state !== "idle"}
            onClick={() =>
              void action("handoff/rollback", {
                epoch: handoff.epoch,
                targetAck: status.session?.instructionHash,
              })
            }
          >
            Pause at rollback boundary
          </Button>
        )}
        {status.session?.state === "unverified" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void action("reconcile", { sessionId: status.session?.id })}
          >
            Reconcile saved provider turn
          </Button>
        )}
      </div>
      {status.pending.map((request) => (
        <Field key={request.key}>
          <FieldLabel>
            {request.kind === "permission" ? "Provider permission request" : "Provider question"}
          </FieldLabel>
          {request.summary && (
            <p className="whitespace-pre-wrap break-words text-sm">{request.summary}</p>
          )}
          {request.status === "responding" && (
            <p className="text-sm">
              Waiting for the provider to acknowledge this decision. It will not be sent again.
            </p>
          )}
          {!request.live && (
            <p className="text-sm">
              This request needs session reconciliation. No decision will be replayed.
            </p>
          )}
          {request.kind === "question" ? (
            <>
              {request.questions?.map((question) => (
                <Field key={question.id}>
                  <FieldLabel htmlFor={`${request.key}-${question.id}`}>
                    {question.question}
                  </FieldLabel>
                  <Input
                    id={`${request.key}-${question.id}`}
                    value={answers[`${request.key}:${question.id}`] ?? ""}
                    onChange={(event) =>
                      setAnswers({
                        ...answers,
                        [`${request.key}:${question.id}`]: event.target.value,
                      })
                    }
                  />
                </Field>
              ))}
              <Button
                size="sm"
                disabled={busy || !request.live || request.status !== "pending"}
                onClick={() =>
                  void action("answer", {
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
                Answer question
              </Button>
            </>
          ) : (
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={busy || !request.live || request.status !== "pending"}
                onClick={() => void action("answer", { key: request.key, decision: "accept" })}
              >
                Approve once
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !request.live || request.status !== "pending"}
                onClick={() => void action("answer", { key: request.key, decision: "decline" })}
              >
                Decline
              </Button>
            </div>
          )}
        </Field>
      ))}
    </FieldSet>
  );
}
