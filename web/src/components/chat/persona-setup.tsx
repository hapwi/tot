import type { ReactNode } from "react";
import { CheckIcon, MaskTheaterIcon, TriangleAlertIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { PersonaIcon, type Persona } from "@/components/act-as";
import type { PersonaSetup } from "@/lib/persona-setup";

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
  const saved = setup.phase === "saved";
  const status = setup.phase === "creating" && setup.updating ? "Updating" : labels[setup.phase];
  return (
    <section
      className="min-w-0 rounded-xl border border-border bg-card p-4"
      aria-label={saved ? "Persona saved" : "Persona setup"}
      data-slot="persona-setup-reply"
      data-setup-flow={setup.flowId}
      data-setup-state={setup.phase}
    >
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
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
            {setup.id && <p className="mt-1 text-xs text-muted-foreground">/{setup.id}</p>}
          </div>
        </div>
        <span
          role="status"
          className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground"
        >
          {setup.phase === "creating" ? (
            <Spinner aria-hidden className="size-3" />
          ) : saved ? (
            <CheckIcon aria-hidden className="size-3 text-(--tot-settled)" />
          ) : setup.phase === "failed" ? (
            <TriangleAlertIcon aria-hidden className="size-3 text-destructive" />
          ) : null}
          {status}
        </span>
      </header>
      <div className="[&>.tot-chat-markdown]:text-sm [&>.tot-chat-markdown]:leading-relaxed">
        {children}
      </div>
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
