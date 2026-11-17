import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { post, providerName } from "@/lib/api";
import { useChatModelMeta } from "@/state/selectors";
import { setupStage } from "@/lib/setup-stage";
import { changeProviders, refreshProviders, useProviders } from "@/lib/provider-store";
import {
  onboardingReasoning,
  providerSetupStatus,
  providerSignIn,
  readyForOnboarding,
  recommendedOnboardingChoice,
  type OnboardingChoice,
} from "@/lib/onboarding";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Spinner } from "@/components/ui/spinner";
import { CheckIcon, ChevronDownIcon, CopyIcon, RefreshCwIcon } from "@/components/icons";
import { Companion } from "@/components/companion";
import { ProviderIcon } from "@/components/provider-icon";
import { ProjectSettings } from "@/components/project-settings";
import { HostConnections } from "@/components/host-connections";

type WelcomeProps = {
  name: string;
  onError: (message: string) => void;
  onChanged: () => void;
  onSuggest: (text: string) => void;
};

export function ConversationStart({ name, onSuggest }: Pick<WelcomeProps, "name" | "onSuggest">) {
  return (
    <section
      className="m-auto flex w-full max-w-lg flex-col gap-6 px-6 py-8"
      aria-labelledby="conversation-start-title"
    >
      <Companion className="size-16 self-center" shadow label={name} />
      <h2
        id="conversation-start-title"
        className="text-center text-2xl font-medium tracking-[-0.15px]"
      >
        What are we working on?
      </h2>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button
          variant="outline"
          onClick={() =>
            onSuggest("Look across my projects and tell me what needs attention first.")
          }
        >
          Review my projects
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            onSuggest("Summarize what changed recently in my projects, with evidence.")
          }
        >
          Recent changes
        </Button>
      </div>
    </section>
  );
}

export function Welcome({ name, onError, onChanged, onSuggest }: WelcomeProps) {
  return <WelcomeContent {...useWelcomeController({ name, onError, onChanged, onSuggest })} />;
}

function useWelcomeController({ name, onError, onChanged, onSuggest }: WelcomeProps) {
  const state = useChatModelMeta();
  const stage = setupStage(state);
  const { snapshot } = useProviders();
  const [draft, setDraft] = useState<OnboardingChoice | null>(null);
  const [step, setStep] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const [projectImport, setProjectImport] = useState(false);
  const steps = ["Model", "Projects", "Devices"];
  function advance(next: number) {
    setStep(next);
    setFurthest((current) => Math.max(current, next));
    setError(null);
  }
  const [effort, setEffort] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const host = snapshot.phase === "ready" ? snapshot.view.host.name : "your Tot host";
  const rows = snapshot.phase === "ready" ? snapshot.view.providers : [];
  const ready = (state.discovery?.providers ?? []).filter((p) =>
    readyForOnboarding(
      p,
      rows.find((row) => row.instanceId === p.providerInstanceId),
    ),
  );
  const recommendation = recommendedOnboardingChoice(ready);
  const choice =
    draft ??
    recommendation ??
    (ready[0]?.models[0]
      ? { providerId: ready[0].providerInstanceId, modelId: ready[0].models[0].id }
      : null);
  const provider = ready.find((p) => p.providerInstanceId === choice?.providerId);
  const model = provider?.models.find((m) => m.id === choice?.modelId);
  const recommended =
    choice?.providerId === recommendation?.providerId &&
    choice?.modelId === recommendation?.modelId;
  const reasoning = onboardingReasoning(model, recommended);
  const reasoningValue = reasoning.choices.some((o) => o.id === effort) ? effort : reasoning.value;
  const needsSetup = state.coordinator?.backend !== "tot-t3";
  const other = rows.filter((row) => !ready.some((p) => p.providerInstanceId === row.instanceId));
  useEffect(() => {
    void refreshProviders();
  }, []);
  const report = useCallback(
    (cause: unknown) => {
      const message =
        cause instanceof Error ? cause.message : "Tot could not complete setup. Try again.";
      setError(message);
      onError(message);
    },
    [onError],
  );
  const refresh = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await post(needsSetup ? "/api/chat/setup" : "/api/chat/catalog", {});
      await refreshProviders();
      onChanged();
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }, [busy, needsSetup, onChanged, report]);
  const refreshOnFocus = useEffectEvent(() => {
    if (!needsSetup && !busy) void refresh();
  });
  useEffect(() => {
    const check = () => {
      refreshOnFocus();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, []);
  async function start() {
    if (busy) return;
    if (!provider || !model) {
      report(
        new Error("Your provider is no longer ready. Go back to Model and check its sign-in."),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await post("/api/chat/selection", {
        providerId: provider.providerInstanceId,
        modelId: model.id,
        ...(reasoning.option && reasoningValue
          ? { options: { [reasoning.option.id]: reasoningValue } }
          : {}),
      });
      onChanged();
    } catch (cause) {
      report(cause);
    } finally {
      setBusy(false);
    }
  }

  return {
    advance,
    busy,
    choice,
    copied,
    error,
    furthest,
    help,
    host,
    model,
    name,
    needsSetup,
    onChanged,
    onSuggest,
    other,
    projectImport,
    provider,
    ready,
    reasoning,
    reasoningValue,
    recommended,
    refresh,
    report,
    rows,
    setBusy,
    setCopied,
    setDraft,
    setEffort,
    setHelp,
    setProjectImport,
    setStep,
    snapshot,
    stage,
    start,
    step,
    steps,
  };
}

function WelcomeContent(viewState: ReturnType<typeof useWelcomeController>) {
  const { busy, error, furthest, name, onSuggest, projectImport, setStep, stage, step, steps } =
    viewState;

  if (stage === "ready") return <ConversationStart name={name} onSuggest={onSuggest} />;
  return (
    <section
      aria-labelledby="welcome-title"
      className="m-auto flex w-full max-w-lg flex-col gap-6 px-5 py-8 sm:px-6 sm:py-10"
    >
      <header className="flex flex-col items-center gap-4 text-center">
        <Companion className="size-16" shadow label={`${name}, your Tot assistant`} />
        <WelcomeContentDetails2 sectionState={{ step, projectImport }} />
      </header>
      <nav aria-label="Setup progress" className="grid grid-cols-3 gap-2">
        {steps.map((title, index) => (
          <button
            key={title}
            type="button"
            disabled={busy || index > furthest}
            aria-current={index === step ? "step" : undefined}
            className="flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium text-muted-foreground aria-current:text-primary disabled:opacity-50"
            onClick={() => setStep(index)}
          >
            <span className="flex size-5 items-center justify-center rounded-full border border-current">
              {index < step ? <CheckIcon className="size-3" /> : index + 1}
            </span>
            {title}
          </button>
        ))}
      </nav>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Setup needs attention</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <WelcomeSetupStep viewState={viewState} />
      {step !== 1 && (
        <footer className="mx-auto max-w-sm text-center text-xs leading-relaxed text-balance text-muted-foreground">
          Sign-ins stay on your Tot host. Your other devices connect to the same Tot.
        </footer>
      )}
    </section>
  );
}

function ProviderSetupOptions({
  viewState,
}: {
  viewState: ReturnType<typeof useWelcomeController>;
}) {
  const {
    busy,
    copied,
    help,
    host,
    onChanged,
    other,
    ready,
    refresh,
    report,
    setBusy,
    setCopied,
    setHelp,
  } = viewState;

  return (
    <Collapsible defaultOpen={ready.length === 0}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group mx-auto flex text-muted-foreground">
          {ready.length ? "Use another provider" : "Connect a provider"}
          <ChevronDownIcon
            data-icon="inline-end"
            className="transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <ul className="flex flex-col divide-y divide-border">
          {other.map((row) => {
            const guide = providerSignIn[row.driver];
            const customProfile = Boolean(
              row.config &&
              (row.config.binaryPath ||
                row.config.homePath ||
                row.config.launchArgs ||
                row.config.environment.length),
            );
            const expanded = help === row.instanceId;
            return (
              <li key={row.instanceId} className="flex flex-col gap-3 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <ProviderIcon driverKind={row.driver} className="size-5" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{row.name}</p>
                    <p className="text-xs text-muted-foreground">{providerSetupStatus(row)}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={expanded}
                    onClick={() => {
                      setHelp(expanded ? null : row.instanceId);
                      setCopied(false);
                    }}
                  >
                    {!row.installed ? "Set up" : !row.enabled ? "Enable" : "Sign in"}
                  </Button>
                </div>
                {expanded && (
                  <div className="flex flex-col items-start gap-3 rounded-xl bg-muted/50 p-4 text-sm">
                    <p className="leading-relaxed">
                      {!row.installed
                        ? `Install ${row.name} on ${host}, then sign in there. Tot will detect its models when you check again.`
                        : !row.enabled
                          ? `${row.name} is installed on ${host}. Enable it in Tot, then check its sign-in.`
                          : `On ${host}, open Terminal and sign in to ${row.name}. Finish the browser login, then check again here.`}
                    </p>
                    {row.installed && !row.enabled && (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await changeProviders("settings", {
                              instanceId: row.instanceId,
                              enabled: true,
                            });
                            await post("/api/chat/catalog", {});
                            onChanged();
                          } catch (cause) {
                            report(cause);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Enable {row.name}
                      </Button>
                    )}
                    {customProfile && (
                      <p className="text-xs text-muted-foreground">
                        This provider uses a custom CLI configuration. Sign in using the same
                        executable, profile and environment configured for it in Tot.
                      </p>
                    )}
                    {guide?.command && !customProfile && row.installed && row.enabled && (
                      <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
                        <code className="min-w-0 break-all text-xs">{guide.command}</code>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Copy sign-in command"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(guide.command!);
                              setCopied(true);
                            } catch (cause) {
                              report(cause);
                            }
                          }}
                        >
                          {copied ? <CheckIcon /> : <CopyIcon />}
                        </Button>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {guide && (
                        <Button variant="link" size="sm" asChild>
                          <a href={guide.docs} target="_blank" rel="noreferrer">
                            {row.installed ? "Sign-in help" : "Installation guide"}
                          </a>
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void refresh()}
                      >
                        {busy && <Spinner data-icon="inline-start" />}I’ve signed in
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function WelcomeContentFieldSet({
  sectionState,
}: {
  sectionState: {
    busy: Parameters<typeof WelcomeContent>[0]["busy"];
    refresh: Parameters<typeof WelcomeContent>[0]["refresh"];
    ready: Parameters<typeof WelcomeContent>[0]["ready"];
    choice: Parameters<typeof WelcomeContent>[0]["choice"];
    setDraft: Parameters<typeof WelcomeContent>[0]["setDraft"];
    setEffort: Parameters<typeof WelcomeContent>[0]["setEffort"];
    rows: Parameters<typeof WelcomeContent>[0]["rows"];
    snapshot: Parameters<typeof WelcomeContent>[0]["snapshot"];
  };
}) {
  const { busy, refresh, ready, choice, setDraft, setEffort, rows, snapshot } = sectionState;
  return (
    <FieldSet disabled={busy}>
      <FieldLegend className="mb-0 flex w-full items-center justify-between gap-2">
        <span>Choose your provider</span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}>
          {busy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Check again
        </Button>
      </FieldLegend>
      {ready.length ? (
        <ToggleGroup
          type="single"
          variant="choice"
          value={choice?.providerId ?? ""}
          className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2"
          onValueChange={(id) => {
            const selected = ready.find((p) => p.providerInstanceId === id);
            if (!selected) return;
            setDraft(
              recommendedOnboardingChoice([selected]) ?? {
                providerId: id,
                modelId: selected.models[0]!.id,
              },
            );
            setEffort(undefined);
          }}
        >
          {ready.map((p) => (
            <ToggleGroupItem
              key={p.providerInstanceId}
              value={p.providerInstanceId}
              aria-label={`Use ${providerName(p)}`}
              className="h-auto min-w-0 justify-start gap-3 px-3 py-3 text-left whitespace-normal"
            >
              <ProviderIcon driverKind={p.driverKind} className="size-6" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate">{providerName(p)}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {rows.find((row) => row.instanceId === p.providerInstanceId)?.auth ===
                  "authenticated"
                    ? "Already signed in"
                    : "Sign-in not verified"}
                </span>
              </span>
              {choice?.providerId === p.providerInstanceId && (
                <CheckIcon aria-hidden className="size-4 shrink-0" />
              )}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {snapshot.phase === "loading"
            ? "Checking your provider sign-ins…"
            : rows.length === 0
              ? "No providers found on this host yet. Install a supported CLI such as Codex or Claude Code there, sign in, then check again."
              : "Connect a provider below. If you have already signed in, check again to detect it."}
        </p>
      )}
    </FieldSet>
  );
}

function WelcomeContentDetails({
  sectionState,
}: {
  sectionState: {
    report: Parameters<typeof WelcomeContent>[0]["report"];
    projectImport: Parameters<typeof WelcomeContent>[0]["projectImport"];
    setProjectImport: Parameters<typeof WelcomeContent>[0]["setProjectImport"];
    setStep: Parameters<typeof WelcomeContent>[0]["setStep"];
    advance: Parameters<typeof WelcomeContent>[0]["advance"];
  };
}) {
  const { report, projectImport, setProjectImport, setStep, advance } = sectionState;
  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-5">
      <ProjectSettings
        onError={report}
        onboarding
        importOpen={projectImport}
        onImportChange={setProjectImport}
      />
      {!projectImport && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Projects are optional. You can add them anytime in Tot.
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          onClick={() => (projectImport ? setProjectImport(false) : setStep(0))}
        >
          {projectImport ? "Back to project options" : "Back"}
        </Button>
        {!projectImport && (
          <Button className="ml-auto" onClick={() => advance(2)}>
            Continue to devices
          </Button>
        )}
      </div>
    </div>
  );
}

function WelcomeContentDetails2({
  sectionState,
}: {
  sectionState: {
    step: Parameters<typeof WelcomeContent>[0]["step"];
    projectImport: Parameters<typeof WelcomeContent>[0]["projectImport"];
  };
}) {
  const { step, projectImport } = sectionState;
  return (
    <div className="flex flex-col gap-2">
      <h1 id="welcome-title" className="text-3xl font-medium tracking-[-0.15px]">
        {step === 1 && projectImport
          ? "Import from T3 Code"
          : ["Welcome to Tot", "Bring your projects", "Take Tot with you"][step]}
      </h1>
      <p className="max-w-sm text-sm leading-relaxed text-balance text-muted-foreground">
        {
          [
            "Your AI project lead, on your computer. Let’s make it yours.",
            projectImport
              ? "Bring your repository folders into Tot. Existing threads stay in T3 Code."
              : "Choose where Tot will work. Your code stays in its existing folders.",
            "Your host does the work. Connect privately from your phone or another computer.",
          ][step]
        }
      </p>
    </div>
  );
}

function WelcomeContentFieldGroup({
  sectionState,
}: {
  sectionState: {
    provider: Parameters<typeof WelcomeContent>[0]["provider"];
    model: Parameters<typeof WelcomeContent>[0]["model"];
    recommended: Parameters<typeof WelcomeContent>[0]["recommended"];
    setDraft: Parameters<typeof WelcomeContent>[0]["setDraft"];
    setEffort: Parameters<typeof WelcomeContent>[0]["setEffort"];
    reasoning: Parameters<typeof WelcomeContent>[0]["reasoning"];
    reasoningValue: Parameters<typeof WelcomeContent>[0]["reasoningValue"];
    busy: Parameters<typeof WelcomeContent>[0]["busy"];
    choice: Parameters<typeof WelcomeContent>[0]["choice"];
    advance: Parameters<typeof WelcomeContent>[0]["advance"];
  };
}) {
  const {
    provider,
    model,
    recommended,
    setDraft,
    setEffort,
    reasoning,
    reasoningValue,
    busy,
    choice,
    advance,
  } = sectionState;
  return (
    provider &&
    model && (
      <FieldGroup className="gap-4 sm:grid sm:grid-cols-[minmax(0,1fr)_8rem] sm:items-start">
        <Field>
          <div className="flex items-center justify-between gap-2">
            <FieldLabel htmlFor="onboarding-model">Model</FieldLabel>
            {recommended && <span className="text-xs font-medium text-primary">Recommended</span>}
          </div>
          <Select
            value={model.id}
            onValueChange={(modelId) => {
              setDraft({ providerId: provider.providerInstanceId, modelId });
              setEffort(undefined);
            }}
          >
            <SelectTrigger id="onboarding-model" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {provider.models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.label || m.id}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {reasoning.option && reasoningValue && (
          <Field>
            <FieldLabel htmlFor="onboarding-reasoning">Reasoning</FieldLabel>
            <Select value={reasoningValue} onValueChange={setEffort}>
              <SelectTrigger id="onboarding-reasoning" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {reasoning.choices.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.label || o.id}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        )}
        <Button
          disabled={busy}
          onClick={() => {
            if (choice) setDraft(choice);
            if (reasoningValue) setEffort(reasoningValue);
            advance(1);
          }}
          className="w-full sm:col-span-2"
        >
          Continue to projects
        </Button>
      </FieldGroup>
    )
  );
}

function WelcomeSetupStep({ viewState }: { viewState: ReturnType<typeof useWelcomeController> }) {
  const {
    advance,
    busy,
    choice,
    model,
    needsSetup,
    other,
    projectImport,
    provider,
    ready,
    reasoning,
    reasoningValue,
    recommended,
    refresh,
    report,
    rows,
    setDraft,
    setEffort,
    setProjectImport,
    setStep,
    snapshot,
    start,
    step,
  } = viewState;

  if (step === 1)
    return (
      <WelcomeContentDetails
        sectionState={{ report, projectImport, setProjectImport, setStep, advance }}
      />
    );
  if (step === 2)
    return (
      <div className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-5">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Tailscale gives Tot a private address on your network. Keep this host running, install
          Tailscale on your other devices, then pair them below.
        </p>
        <HostConnections onError={report} onboarding />
        <div className="flex items-center gap-3">
          <Button variant="ghost" disabled={busy} onClick={() => setStep(1)}>
            Back
          </Button>
          <Button className="ml-auto" disabled={busy} onClick={() => void start()}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "Preparing Tot…" : "Start using Tot"}
          </Button>
        </div>
        <Button variant="link" size="sm" disabled={busy} onClick={() => void start()}>
          Keep it local for now
        </Button>
      </div>
    );
  if (needsSetup)
    return (
      <div className="flex flex-col items-start gap-4 rounded-2xl border border-border bg-card p-5">
        <div className="flex flex-col gap-1">
          <h2 className="font-medium">Start your Tot host</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Tot will check the providers installed on this computer and reuse their existing
            sign-ins.
          </p>
        </div>
        <Button disabled={busy} onClick={() => void refresh()}>
          {busy && <Spinner data-icon="inline-start" />}
          {busy ? "Preparing Tot…" : "Set up Tot"}
        </Button>
      </div>
    );
  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-5">
      <WelcomeContentFieldSet
        sectionState={{ busy, refresh, ready, choice, setDraft, setEffort, rows, snapshot }}
      />
      {
        <WelcomeContentFieldGroup
          sectionState={{
            provider,
            model,
            recommended,
            setDraft,
            setEffort,
            reasoning,
            reasoningValue,
            busy,
            choice,
            advance,
          }}
        />
      }
      {other.length > 0 && <ProviderSetupOptions viewState={viewState} />}
      {snapshot.phase === "error" && (
        <p role="status" className="text-sm text-muted-foreground">
          Provider sign-ins could not be checked. Check again to retry.
        </p>
      )}
    </div>
  );
}
