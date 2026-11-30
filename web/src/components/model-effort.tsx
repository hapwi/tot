import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { post, type ModelOption, type ModelOptionValues, type TotState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { selectionValues } from "@/lib/model-options";
import { useSettingQueue } from "@/hooks/use-setting-queue";

type Selection = TotState["selection"];

export function useModelEffort(
  selection: Selection | undefined,
  options: ModelOption[],
  native: boolean,
  onChanged: () => void,
  onError: (message: string) => void,
) {
  const chosen = useSettingQueue(
    JSON.stringify([selection?.providerId, selection?.modelId]),
    selectionValues(options, selection?.options),
  );
  const option = options.find(
    (option) => option.type === "select" && /effort|reason/i.test(`${option.id} ${option.label}`),
  );
  const effort = option?.type === "select" ? option : undefined;
  const value = effort ? chosen.value[effort.id] : undefined;
  const label = effort?.options.find((choice) => choice.id === value)?.label;
  const change = (id: string) => {
    if (!selection || !effort?.options.some((choice) => choice.id === id)) return;
    const next: ModelOptionValues = { ...chosen.queue.getSnapshot().value, [effort.id]: id };
    void chosen.queue.write(
      next,
      async (options) => {
        await post(native ? "/api/chat/selection" : "/api/selection", {
          providerId: selection.providerId,
          modelId: selection.modelId,
          options,
          runtimeMode: selection.runtimeMode,
        });
        onChanged();
      },
      (error) =>
        onError(error instanceof Error ? error.message : "Could not change reasoning effort."),
    );
  };
  return { effort, value, label, change, pending: chosen.pending > 0 };
}

// Docked effort column adapted from the checker's ComposerControlsBar/ProviderModelPicker (MIT).
export function ModelEffort({
  control,
  disabled,
  className,
  heading = true,
}: {
  control: ReturnType<typeof useModelEffort>;
  disabled: boolean;
  className?: string;
  heading?: boolean;
}) {
  return (
    <section
      data-model-picker-effort=""
      aria-label="Reasoning effort"
      className={cn("flex w-28 shrink-0 flex-col gap-1 overflow-y-auto border-l p-2", className)}
    >
      {heading && (
        <span className="px-1 py-1 text-xs font-medium text-muted-foreground">Reasoning</span>
      )}
      {control.effort ? (
        <RadioGroup
          value={typeof control.value === "string" ? control.value : ""}
          onValueChange={control.change}
          disabled={disabled}
          aria-label="Reasoning effort"
        >
          {control.effort.options.map((choice) => (
            <label
              key={choice.id}
              className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-2 text-xs hover:bg-muted has-checked:bg-muted has-disabled:opacity-50"
            >
              <RadioGroupItem value={choice.id} aria-label={choice.label} />
              <span>{choice.label}</span>
            </label>
          ))}
        </RadioGroup>
      ) : (
        <span className="px-1 py-2 text-xs text-muted-foreground">
          This model has no effort setting.
        </span>
      )}
    </section>
  );
}
