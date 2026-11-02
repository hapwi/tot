import { isConnected, post } from "@/lib/api";
import { useMeta } from "@/state/selectors";
import { setupStage } from "@/lib/setup-stage";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ChevronDownIcon } from "@/components/icons";
import { Companion } from "@/components/companion";
import {
  ConnectForm,
  IntegrationList,
  RefreshDiscoveryButton,
  WelcomeConnect,
} from "@/components/integrations";
import { ModelPicker } from "@/components/model-picker";

type WelcomeProps = {
  name: string;
  onError: (message: string) => void;
  onChanged: () => void;
  onSuggest: (text: string) => void;
};

// The one welcome moment: connect, pick a lead model, then start talking.
// Tot works across every project T3 authorizes, so nothing here asks for a project.
// The onboarding moment is the one centered screen: the companion above its words, then one card.
export function Welcome({ name, onError, onChanged, onSuggest }: WelcomeProps) {
  const state = useMeta();
  const stage = setupStage(state);
  const projectCount = state.discovery?.projects.length ?? 0;
  const expired = Boolean(state.connection && !isConnected(state));

  const copy = {
    connect: {
      title: expired ? "Reconnect to T3 Code" : "Connect your T3 Code instance",
      description: expired
        ? "T3 authorization has expired. Reconnect to pick up where we left off; your conversation is still here."
        : "Set up Tot on this host, then add your project folders in Settings → Projects.",
    },
    discover: {
      title: "Authorization saved",
      description: "T3 discovery did not finish. Retry it without signing in again.",
    },
    model: {
      title: "Who should lead the work?",
      description: `Choose the model that thinks for ${name}. Tot runs work in its own project threads${projectCount ? ` across your ${projectCount} projects` : ""}. You can change this any time.`,
    },
    ready: {
      title: "What are we working on?",
      description:
        "Tell me the outcome you need, in any of your projects. I’ll coordinate the work in Tot and keep you posted.",
    },
  }[stage];

  return (
    <section
      aria-labelledby="welcome-title"
      className="m-auto flex w-full max-w-md flex-col gap-7 px-5 pt-16 pb-8 sm:max-w-lg sm:pb-[10vh]"
    >
      <header className="flex flex-col items-center gap-5 text-center">
        <Companion className="size-20 sm:size-24" shadow label={`${name}, your Tot Bot`} />
        <div className="flex min-w-0 flex-col gap-2">
          <h2
            id="welcome-title"
            className="text-2xl font-semibold tracking-tight text-balance sm:text-[1.75rem]"
          >
            {copy.title}
          </h2>
          <p className="mx-auto max-w-md text-[0.95rem] leading-relaxed text-balance text-muted-foreground">
            {copy.description}
          </p>
        </div>
      </header>
      {state.connectionError && stage !== "ready" && (
        <Alert variant="destructive">
          <AlertTitle>T3 connection problem</AlertTitle>
          <AlertDescription>{state.connectionError}</AlertDescription>
        </Alert>
      )}
      {stage === "connect" && (
        <div className="tot-card w-full rounded-2xl p-5">
          <WelcomeConnect state={state} onError={onError} />
        </div>
      )}
      {stage === "discover" && (
        <div className="flex w-full flex-col gap-4 tot-card rounded-2xl p-5">
          <RefreshDiscoveryButton
            onError={onError}
            onDone={onChanged}
            label="Retry T3 discovery"
            variant="default"
          />
          <ConnectForm state={state} onError={onError} />
        </div>
      )}
      {stage === "model" && (
        <div className="flex w-full flex-col gap-4 tot-card rounded-2xl p-5">
          {!state.connection && state.projectExecution === "tot" && (
            <Button
              onClick={() => {
                void post("/api/chat/setup", {})
                  .then(onChanged)
                  .catch((error) => onError(error.message));
              }}
            >
              Set up Tot
            </Button>
          )}
          <Field>
            <FieldLabel htmlFor="welcome-model">Lead model</FieldLabel>
            <ModelPicker
              id="welcome-model"
              onError={onError}
              onChanged={onChanged}
              size="default"
              className="w-full"
            />
            <FieldDescription>Models come from Tot’s provider settings.</FieldDescription>
          </Field>
          <RefreshDiscoveryButton onError={onError} onDone={onChanged} variant="ghost" />
        </div>
      )}
      {stage === "ready" && (
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            "Look across my projects and tell me what needs attention first.",
            "Summarize what changed recently in my projects, with evidence.",
          ].map((text) => (
            <button
              key={text}
              type="button"
              className="tot-card tot-card-interactive focus-ring px-3.5 py-3 text-left text-[0.8125rem] leading-snug text-foreground/85 shadow-xs transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => onSuggest(text)}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      {/* Before T3 answers there is nothing verified to list, so integrations wait until after connecting. */}
      {(stage === "discover" || stage === "model") && (
        <Collapsible className="-mt-2 w-full">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="group/integrations -ml-2.5 text-muted-foreground"
            >
              Available integrations
              <ChevronDownIcon
                data-icon="inline-end"
                className="transition-transform group-data-[state=open]/integrations:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <IntegrationList state={state} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}
