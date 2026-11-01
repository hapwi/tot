import { useState } from "react";
import { everydayWorkflows } from "../../../src/shared/everyday-workflows.ts";
import { post } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

export function EverydayWorkflows() {
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (prompt: string) => {
    setSaving(true);
    try {
      await post("/api/prompt-stash", {
        put: [
          {
            id: `workflow:${crypto.randomUUID()}`,
            createdAt: new Date().toISOString(),
            prompt,
            attachments: [],
            droppedImageNames: [],
          },
        ],
      });
      setMessage(
        "Saved. Open Saved prompts in the composer on any connected device to review and send it.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this prompt. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Collapsible className="rounded-xl border border-border/60 p-4">
      <CollapsibleTrigger className="text-sm font-medium">Everyday workflows</CollapsibleTrigger>
      <CollapsibleContent className="mt-3 space-y-4">
        <p className="text-sm text-muted-foreground">
          Prepare a request for your next meeting, inbox or document. Tot checks service access when
          you send it.
        </p>
        {everydayWorkflows.map((workflow) => (
          <div key={workflow.id} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">{workflow.title}</p>
              <p className="text-xs text-muted-foreground">
                {workflow.description} Uses: {workflow.requires}.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => void save(workflow.prompt)}
            >
              Save prompt
            </Button>
          </div>
        ))}
        {message && (
          <p role="status" className="text-sm text-muted-foreground">
            {message}
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
