import { useEffect, useRef, useState } from "react";
import { holdComposerPopup } from "@/lib/composer-overlay";
import { RefreshCwIcon, SlidersHorizontalIcon } from "@/components/icons";

import { post, type ModelOption, type ModelOptionValues } from "@/lib/api";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSettingQueue } from "@/hooks/use-setting-queue";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { usePreferences } from "@/components/preferences";
import { useChatModelMeta } from "@/state/selectors";
import { allowedRuntimeModes, runtimeModeConfig, runtimeModeLabel } from "@/lib/runtime-modes";

type ComposerSettingsProps = {
  /** Why model options cannot change right now, or null when they can. */
  locked: string | null;
  /** Offers Reconcile when there is live or failed work to compare against T3. */
  canReconcile?: boolean;
  onError: (message: string) => void;
  onChanged: () => void;
};

// The saved selection wins; T3's live value and advertised default fill any gaps.
// Tot's chosen defaults when the selection has no saved value: High reasoning and the standard
// (not fast) tier, but only when the model actually advertises those choices.
function policyValue(option: ModelOption): string | boolean | undefined {
  const name = `${option.id} ${option.label}`;
  if (option.type === "boolean") return /fast/i.test(name) ? false : undefined;
  const pick = (...ids: string[]) => {
    const wanted = new Set(ids);
    return option.options.find(
      (choice) => wanted.has(choice.id.toLowerCase()) || wanted.has(choice.label.toLowerCase()),
    )?.id;
  };
  if (/effort|reason/i.test(name)) return pick("high");
  if (/tier|speed|fast/i.test(name)) return pick("standard", "default");
  return undefined;
}

function selectionValues(options: ModelOption[], saved: ModelOptionValues | undefined) {
  const values: ModelOptionValues = {};
  for (const option of options) {
    const value = effectiveValue(option, saved);
    if (value !== undefined) values[option.id] = value;
  }
  return values;
}

// The saved selection wins, then Tot's policy, then T3's live value and advertised default.
function effectiveValue(
  option: ModelOption,
  saved: ModelOptionValues | undefined,
): string | boolean | undefined {
  const value = saved?.[option.id];
  if (option.type === "boolean")
    return typeof value === "boolean"
      ? value
      : (policyValue(option) ?? option.currentValue ?? undefined);
  if (typeof value === "string" && option.options.some((c) => c.id === value)) return value;
  return policyValue(option) ?? option.currentValue ?? option.options.find((c) => c.isDefault)?.id;
}

export function ComposerSettings({
  locked,
  canReconcile,
  onError,
  onChanged,
}: ComposerSettingsProps) {
  const { saved } = usePreferences();
  const state = useChatModelMeta();
  const coordinator = state.coordinator?.backend === "tot-provider" ? state.coordinator : null;
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const opening = useRef(0);
  const popup = useRef<ReturnType<typeof holdComposerPopup>>(null);
  useEffect(
    () => () => {
      opening.current++;
      popup.current?.release();
    },
    [],
  );
  const changeOpen = (next: boolean) => {
    const request = ++opening.current;
    if (!next || popup.current) {
      popup.current?.release();
      popup.current = null;
      setOpen(false);
      return;
    }
    const hold = holdComposerPopup();
    if (!hold) {
      setOpen(true);
      return;
    }
    popup.current = hold;
    const show = () => {
      if (opening.current === request) setOpen(true);
      else hold.release();
    };
    void hold.ready.then(show, () => {
      hold.release();
      if (popup.current === hold) popup.current = null;
      if (opening.current === request) setOpen(true);
    });
  };
  const selection = state.selection;
  const provider = state.discovery?.providers.find(
    (p) => p.providerInstanceId === selection?.providerId,
  );
  const model = provider?.models.find((m) => m.id === selection?.modelId);
  const ceiling = state.discovery?.runtimeMode;
  const accessModes =
    !coordinator && selection ? allowedRuntimeModes(provider?.runtimeModes, ceiling) : [];
  const access = selection?.runtimeMode ?? ceiling;
  const options = coordinator ? [] : (model?.options ?? []);
  const selectionKey = JSON.stringify([
    state.instanceId,
    selection?.providerId,
    selection?.modelId,
  ]);
  const chosen = useSettingQueue(selectionKey, {
    options: selectionValues(options, selection?.options),
    runtimeMode: selection?.runtimeMode ?? ceiling,
  });
  const workflow = useSettingQueue(`${state.instanceId}:hapstack`, saved.hapstack);
  const values = chosen.value.options;
  const accessValue = chosen.value.runtimeMode ?? access;
  const saving = chosen.pending > 0 || workflow.pending > 0;

  function setChoice(next: typeof chosen.value, message: string) {
    if (!selection) return;
    void chosen.queue.write(
      next,
      async (value) => {
        await post(
          state.coordinator?.backend === "tot-t3" ? "/api/chat/selection" : "/api/selection",
          { providerId: selection.providerId, modelId: selection.modelId, ...value },
        );
        onChanged();
      },
      (error) => onError(error instanceof Error ? error.message : message),
    );
  }
  function setOption(id: string, value: string | boolean) {
    const current = chosen.queue.getSnapshot().value;
    setChoice(
      { ...current, options: { ...current.options, [id]: value } },
      "Could not change the model setting.",
    );
  }
  function setAccess(runtimeMode: string) {
    setChoice(
      { ...chosen.queue.getSnapshot().value, runtimeMode },
      "Could not change execution access.",
    );
  }
  function setHapstack(hapstack: boolean) {
    // Save the actual preferences, never an unsaved appearance preview.
    void workflow.queue.write(
      hapstack,
      async (value) => {
        await post("/api/preferences", { ...saved, hapstack: value });
        onChanged();
      },
      (error) =>
        onError(error instanceof Error ? error.message : "Hapstack setting was not saved."),
    );
  }

  async function reconcile() {
    setBusy("reconcile");
    try {
      await post("/api/reconcile", {});
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Reconcile failed.");
    } finally {
      setBusy(null);
    }
  }

  const optionsDisabled = Boolean(locked) || busy !== null;
  const section = "px-3 pt-3 pb-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase";
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <InputGroupButton
          size="icon-sm"
          className="rounded-full"
          aria-label="Run settings"
          title="Run settings"
        >
          <SlidersHorizontalIcon />
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        aria-label="Run settings"
        className="w-[min(22rem,calc(100vw-1rem))] max-h-[var(--radix-popover-content-available-height)] gap-0 overflow-x-hidden overflow-y-auto p-0"
      >
        {locked && (
          <p className="border-b border-border px-3 py-2 text-ui-xs text-muted-foreground">
            {locked}
          </p>
        )}
        {options.length > 0 && (
          <section aria-label="Model" className="pb-2">
            <h3 className={section}>Model</h3>
            <div className="flex flex-col gap-3 px-3 pt-1">
              {options.map((option) => {
                const id = `composer-option-${option.id}`;
                return (
                  <div
                    key={option.id}
                    className={cn("flex flex-col gap-1.5", optionsDisabled && "opacity-60")}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor={id} className="text-ui font-medium">
                        {option.label}
                      </label>
                      {option.type === "boolean" && (
                        <Switch
                          id={id}
                          checked={values[option.id] === true}
                          disabled={optionsDisabled}
                          onCheckedChange={(value) => setOption(option.id, value)}
                        />
                      )}
                    </div>
                    {option.type === "boolean" ? null : option.options.length <= 5 ? (
                      <ToggleGroup
                        id={id}
                        type="single"
                        variant="outline"
                        size="sm"
                        value={String(values[option.id] ?? "")}
                        disabled={optionsDisabled}
                        aria-label={option.label}
                        className="w-full *:flex-1 *:data-[state=on]:bg-primary *:data-[state=on]:text-primary-foreground"
                        onValueChange={(value) => {
                          if (value) setOption(option.id, value);
                        }}
                      >
                        {option.options.map((choice) => (
                          <ToggleGroupItem
                            key={choice.id}
                            value={choice.id}
                            title={choice.description ?? undefined}
                            className="text-ui-xs"
                          >
                            {choice.label}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                    ) : (
                      <Select
                        value={String(values[option.id] ?? "")}
                        disabled={optionsDisabled}
                        onValueChange={(value) => setOption(option.id, value)}
                      >
                        <SelectTrigger id={id} size="sm" aria-label={option.label} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {option.options.map((choice) => (
                              <SelectItem
                                key={choice.id}
                                value={choice.id}
                                title={choice.description ?? undefined}
                              >
                                {choice.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {accessModes.length > 0 && (
          <section aria-label="Access" className={cn("pb-1", options.length > 0 && "border-t border-border")}>
            <h3 className={section}>Access</h3>
            <RadioGroupPrimitive.Root
              value={accessValue ?? ""}
              disabled={optionsDisabled}
              onValueChange={setAccess}
              aria-label="Execution access"
              className="flex flex-col gap-px p-1 pt-0"
            >
              {accessModes.map((mode) => {
                const config = runtimeModeConfig[mode];
                const Icon = config?.icon;
                return (
                  <RadioGroupPrimitive.Item
                    key={mode}
                    value={mode}
                    className="group/access flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-60 data-[state=checked]:bg-accent"
                  >
                    {Icon && (
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-data-[state=checked]/access:text-primary" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-ui font-medium">{runtimeModeLabel(mode)}</span>
                      {config?.description && (
                        <span className="text-ui-xs leading-snug text-muted-foreground">
                          {config.description}
                        </span>
                      )}
                    </span>
                    <span
                      aria-hidden
                      className="mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border border-input group-data-[state=checked]/access:border-primary"
                    >
                      <RadioGroupPrimitive.Indicator className="size-1.5 rounded-full bg-primary" />
                    </span>
                  </RadioGroupPrimitive.Item>
                );
              })}
            </RadioGroupPrimitive.Root>
          </section>
        )}
        <section aria-label="Workflow" className="border-t border-border pb-2">
          <h3 className={section}>Workflow</h3>
          <label
            htmlFor="composer-hapstack"
            className={cn(
              "mx-1 flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent",
              busy !== null && "pointer-events-none opacity-60",
            )}
          >
            <img src="/assets/brands/hapstack.png" alt="" className="size-5 shrink-0 object-contain" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-ui font-medium">Hapstack</span>
              <span className="text-ui-xs text-muted-foreground">Use your Hapstack playbooks</span>
            </span>
            <Switch
              id="composer-hapstack"
              checked={workflow.value}
              disabled={busy !== null}
              onCheckedChange={setHapstack}
            />
          </label>
        </section>
        {(saving || canReconcile) && (
          <div className="flex min-h-9 items-center gap-2 border-t border-border px-3 py-1.5">
            {saving && (
              <p role="status" className="flex-1 text-ui-xs text-muted-foreground">
                Saving changes…
              </p>
            )}
            {canReconcile && (
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto text-muted-foreground hover:text-foreground"
                disabled={busy !== null || saving}
                onClick={() => void reconcile()}
              >
                <RefreshCwIcon />
                Reconcile with T3
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
