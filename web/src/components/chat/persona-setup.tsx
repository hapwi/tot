import type { ReactNode } from "react";
import {
  CheckIcon,
  MaskTheaterIcon,
  MessageCircleQuestionIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { PersonaIcon, type Persona } from "@/components/act-as";
import type { PersonaSetup } from "@/lib/persona-setup";
import { cn } from "@/lib/utils";
import { useDirectChat } from "./chat-context";

/** Setup questions are answered in the request band above the composer, or in the composer itself. */
function focusAnswer(session: ReturnType<typeof useDirectChat>, setup: PersonaSetup) {
  const question =
    setup.requestId && session
      ? Array.from(document.querySelectorAll<HTMLElement>("[data-question-card]")).find(
          (card) =>
            card.dataset.questionThread === session.thread.threadId &&
            card.dataset.questionEnvironment === session.environmentId &&
            card.dataset.questionRequest === setup.requestId,
        )
      : null;
  const target =
    question ??
    document.querySelector<HTMLElement>(
      ".tot-composer-tray [data-testid='composer-editor'], .tot-composer-tray [data-slot='input-group-control']",
    );
  question?.querySelector<HTMLButtonElement>("button[aria-expanded='false']")?.click();
  requestAnimationFrame(() => {
    target?.scrollIntoView({ block: "nearest" });
    const control = question?.querySelector<HTMLElement>(
      "input:not(:disabled), textarea:not(:disabled)",
    );
    (control ?? target)?.focus({ preventScroll: true });
  });
}

/** Creation intent is a byline; the assistant owns the single updating setup card. */
export function PersonaSetupStart() {
  return (
    <div
      className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"
      data-slot="persona-setup-start"
    >
      <MaskTheaterIcon aria-hidden className="size-4" />
      <span>New persona</span>
    </div>
  );
}
const labels = {
  creating: "Creating",
  input: "Needs your input",
  review: "Ready to review",
  draft: "Draft ready",
  saved: "Saved",
  failed: "Could not save",
};

export function PersonaSetupReply({
  setup,
  persona,
  children,
}: {
  setup: PersonaSetup;
  persona?: Persona;
  children: ReactNode;
}) {
  const session = useDirectChat();
  const saved = setup.phase === "saved";
  const status = setup.phase === "creating" && setup.updating ? "Updating" : labels[setup.phase];
  // Input and review both stop the flow until the user replies, so the card says where to answer.
  const waiting = setup.phase === "input" || setup.phase === "review";
  return (
    <section
      className="min-w-0 rounded-xl border border-border bg-card p-4"
      aria-label={saved ? "Persona saved" : "Persona setup"}
      data-slot="persona-setup-reply"
      data-setup-flow={setup.flowId}
      data-setup-state={setup.phase}
    >
      <header className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {persona ? (
            <PersonaIcon persona={persona} className="size-8 rounded-lg" />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <MaskTheaterIcon aria-hidden className="size-4" />
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{setup.name ?? "New persona"}</p>
            {setup.id && <p className="mt-0.5 text-xs text-muted-foreground">/{setup.id}</p>}
          </div>
        </div>
        <span
          role="status"
          className={cn(
            "inline-flex items-center gap-1.5 text-xs",
            waiting ? "font-medium text-(--tot-waiting)" : "text-muted-foreground",
          )}
        >
          {setup.phase === "creating" ? (
            <Spinner aria-hidden className="size-3" />
          ) : saved ? (
            <CheckIcon aria-hidden className="size-3 text-(--tot-settled)" />
          ) : setup.phase === "failed" ? (
            <TriangleAlertIcon aria-hidden className="size-3 text-destructive" />
          ) : waiting ? (
            <MessageCircleQuestionIcon aria-hidden className="size-3.5" />
          ) : null}
          {status}
        </span>
      </header>
      <div className="[&>.tot-chat-markdown]:text-sm [&>.tot-chat-markdown]:leading-relaxed">
        {children}
      </div>
      {waiting && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
          <p className="min-w-0 flex-1 text-ui">
            {setup.phase === "review"
              ? "Approve the draft or say what to change."
              : "Answer to continue setting up this persona."}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="min-h-11 md:min-h-8"
            onClick={() => focusAnswer(session, setup)}
          >
            {setup.phase === "review" ? "Reply" : "Answer"}
          </Button>
        </div>
      )}
      {saved && setup.id && (
        <div className="mt-4 border-t border-border pt-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              window.dispatchEvent(new CustomEvent("tot-compose", { detail: `/${setup.id} ` }))
            }
          >
            Use persona
          </Button>
        </div>
      )}
    </section>
  );
}
