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
type Action = (path: string, input?: object) => Promise<void>;
type Choice = { modelId: string; effort: string; tier: string; access: string };
const noChoice: Choice = { modelId: "", effort: "", tier: "", access: "" };

function SetupActions({
  status,
  busy,
  action,
}: {
  status: CoordinatorStatus;
  busy: boolean;
  action: Action;
}) {
  return (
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
      {status.config ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("discover")}>
          Refresh coordinator models
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void action("configure")}
        >
          Use logged-in user Codex CLI
        </Button>
      )}
      {status.config && status.catalog && !status.catalog.authenticated && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("login")}>
          Sign in with Codex
        </Button>
      )}
    </div>
  );
}

function KeepSavedChoice({
  status,
  busy,
  action,
}: {
  status: CoordinatorStatus;
  busy: boolean;
  action: Action;
}) {
  const retained = status.requestedLegacySelection;
  const retainedModel = status.catalog?.models.find((model) => model.id === retained?.modelId);
  if (
    retained?.providerId !== "codex" ||
    !retainedModel ||
    !status.requestedOptions?.effort ||
    !status.requestedOptions.serviceTier
  )
    return null;
  return (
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
  );
}

function ChoiceSelect({
  id,
  label,
  value,
  placeholder,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <select
        id={id}
        aria-label={label}
        className="h-9 rounded-md border bg-background px-2 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

const accessOptions = [
  { value: "approval-required", label: "Ask for approval" },
  { value: "auto-accept-edits", label: "Allow workspace edits" },
  { value: "full-access", label: "Full access" },
];

function ModelSelection({
  status,
  catalog,
  choice,
  onChoice,
  busy,
  action,
}: {
  status: CoordinatorStatus;
  catalog: NonNullable<CoordinatorStatus["catalog"]>;
  choice: Choice;
  onChoice: (choice: Choice) => void;
  busy: boolean;
  action: Action;
}) {
  const model = catalog.models.find((model) => model.id === choice.modelId);
  const efforts = model?.supportedReasoningEfforts ?? [];
  return (
    <>
      <KeepSavedChoice status={status} busy={busy} action={action} />
      <FieldDescription>
        Account authentication, discovered suggestions, configured custom models and provider
        acceptance are separate. Configured capabilities may use T3's first built-in fallback; the
        provider's actual acknowledgement or error is authoritative.
      </FieldDescription>
      <ChoiceSelect
        id="provider-model"
        label="Coordinator model"
        value={choice.modelId}
        placeholder="Choose an exact discovered or configured model"
        options={catalog.models.map((model) => ({
          value: model.id,
          label: `${model.label ?? model.id}${model.isCustom ? " (configured custom)" : ""}`,
        }))}
        onChange={(modelId) => onChoice({ ...choice, modelId, effort: "", tier: "" })}
      />
      <ChoiceSelect
        id="provider-effort"
        label="Reasoning effort"
        value={choice.effort}
        placeholder="Choose a configured effort"
        options={efforts.map((option) => ({
          value: option.reasoningEffort,
          label: option.reasoningEffort,
        }))}
        onChange={(effort) => onChoice({ ...choice, effort })}
      />
      <ChoiceSelect
        id="provider-tier"
        label="Service tier"
        value={choice.tier}
        placeholder="Choose a service tier"
        options={(model?.serviceTiers ?? []).map((option) => ({
          value: option.id,
          label: option.name ?? option.id,
        }))}
        onChange={(tier) => onChoice({ ...choice, tier })}
      />
      <ChoiceSelect
        id="provider-access"
        label="Coordinator access"
        value={choice.access}
        placeholder="Choose access within the worker grant"
        options={accessOptions}
        onChange={(access) => onChoice({ ...choice, access })}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={
          busy ||
          !choice.modelId ||
          Boolean(efforts.length && !choice.effort) ||
          !choice.tier ||
          !choice.access
        }
        onClick={() =>
          void action("selection", {
            profileId: catalog.profileId,
            modelId: choice.modelId,
            effort: choice.effort || undefined,
            serviceTier: choice.tier,
            runtimeMode: choice.access,
          })
        }
      >
        Save coordinator choice
      </Button>
      <FieldDescription>
        The saved T3 choice is preserved. Exact IDs pass through without aliases. Saving a choice
        does not confirm native provider acceptance.
      </FieldDescription>
    </>
  );
}

function WorkerEvents({
  workerStream,
  busy,
  action,
}: {
  workerStream: CoordinatorStatus["workerStream"];
  busy: boolean;
  action: Action;
}) {
  const [credential, setCredential] = useState("");
  return (
    <Field>
      <FieldLabel htmlFor="worker-event-credential">Worker event connection</FieldLabel>
      <FieldDescription>
        {workerStream.state.reason ?? `Worker events ${workerStream.state.phase}.`} Use a separate
        normal-T3 pairing link granting only orchestration:read. Enter its credential privately
        here.
      </FieldDescription>
      {!workerStream.authenticated && (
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
  );
}

function HandoffActions({
  status,
  busy,
  action,
}: {
  status: CoordinatorStatus;
  busy: boolean;
  action: Action;
}) {
  const handoff = status.handoff;
  const awaiting = handoff?.phase === "awaiting-ack";
  return (
    <div className="flex flex-wrap gap-2">
      {status.selection &&
        status.workerStream.authenticated &&
        status.backend !== "tot-provider" &&
        !awaiting && (
          <Button size="sm" disabled={busy} onClick={() => void action("handoff/prepare")}>
            Prepare safe handoff
          </Button>
        )}
      {awaiting && (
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
  );
}

function ProviderRequest({
  request,
  busy,
  action,
}: {
  request: CoordinatorStatus["pending"][number];
  busy: boolean;
  action: Action;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const disabled = busy || !request.live || request.status !== "pending";
  return (
    <Field>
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
              <FieldLabel htmlFor={`${request.key}-${question.id}`}>{question.question}</FieldLabel>
              <Input
                id={`${request.key}-${question.id}`}
                value={answers[question.id] ?? ""}
                onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })}
              />
            </Field>
          ))}
          <Button
            size="sm"
            disabled={disabled}
            onClick={() =>
              void action("answer", {
                key: request.key,
                answers: Object.fromEntries(
                  request.questions?.map((question) => [
                    question.id,
                    { answers: [answers[question.id] ?? ""] },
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
            disabled={disabled}
            onClick={() => void action("answer", { key: request.key, decision: "accept" })}
          >
            Approve once
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void action("answer", { key: request.key, decision: "decline" })}
          >
            Decline
          </Button>
        </div>
      )}
    </Field>
  );
}

export function ProviderCoordinatorSettings({ status, onError, refresh }: Props) {
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState(noChoice);
  const [login, setLogin] = useState<{ verificationUrl: string; userCode: string } | null>(null);
  if (!status || status.backend === "tot-t3" || status.backend === "paused") return null;
  const handoff = status.handoff;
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
      <SetupActions status={status} busy={busy} action={action} />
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
        <ModelSelection
          status={status}
          catalog={status.catalog}
          choice={choice}
          onChoice={setChoice}
          busy={busy}
          action={action}
        />
      )}
      {status.selection && (
        <p className="text-xs text-muted-foreground">
          Saved {status.selection.modelId} · {status.selection.effort} ·{" "}
          {status.selection.serviceTier} · {status.selection.runtimeMode}.
        </p>
      )}
      <WorkerEvents workerStream={status.workerStream} busy={busy} action={action} />
      {handoff && (
        <p role="status" className="text-sm">
          Handoff {handoff.phase}.{" "}
          {handoff.phase === "awaiting-ack"
            ? "The exact old source owner must acknowledge this epoch, then finish its turn and accepted children."
            : ""}
        </p>
      )}
      <HandoffActions status={status} busy={busy} action={action} />
      {status.pending.map((request) => (
        <ProviderRequest key={request.key} request={request} busy={busy} action={action} />
      ))}
    </FieldSet>
  );
}
