import type { ReactNode } from "react";
import { CheckIcon, MaskTheaterIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { PersonaIcon } from "@/components/act-as";
import { usePersonas } from "@/lib/act-as";
import type { PersonaSetup } from "@/lib/persona-setup";

export function PersonaSetupStart() {
  return (
    <div
      className="mb-3 flex w-full items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4"
      data-slot="persona-setup-start"
    >
      <MaskTheaterIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
      <div className="min-w-0">
        <p className="text-sm font-medium">Persona setup</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Define its job, access and reporting with Tot. You’ll review the persona before saving it.
        </p>
      </div>
    </div>
  );
}

export function PersonaSetupReply({
  setup,
  children,
}: {
  setup: PersonaSetup;
  children: ReactNode;
}) {
  const personas = usePersonas();
  const saved = setup.phase === "saved" ? setup : null;
  const persona = saved ? personas.find((item) => item.id === saved.id) : null;
  return (
    <section
      className="min-w-0 rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:p-5"
      aria-label={saved ? "Persona saved" : "Persona setup"}
      data-slot="persona-setup-reply"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-primary/10 pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {persona ? (
            <PersonaIcon persona={persona} className="size-8 rounded-lg" />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              {saved ? (
                <CheckIcon aria-hidden className="size-4" />
              ) : (
                <MaskTheaterIcon aria-hidden className="size-4" />
              )}
            </span>
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium">{saved ? saved.name : "Persona setup"}</p>
            <p className="text-xs text-muted-foreground">
              {saved ? `Saved · /${saved.id}` : "In progress · Review before saving"}
            </p>
          </div>
        </div>
        {persona && saved && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              window.dispatchEvent(new CustomEvent("tot-compose", { detail: `/${saved.id} ` }))
            }
          >
            Use persona
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}
