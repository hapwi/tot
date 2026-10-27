import { useEffect, useRef, useState } from "react";
import { holdComposerPopup } from "@/lib/composer-overlay";
import {
  GaugeIcon,
  BrainIcon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldCheckIcon,
} from "@/components/icons";

import { post, type ModelOption, type ModelOptionValues } from "@/lib/api";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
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
import { Separator } from "@/components/ui/separator";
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
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <InputGroupButton size="icon-sm" className="rounded-full" aria-label="Composer settings">
          <SettingsIcon />
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        aria-label="Composer settings"
        className="w-80 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-x-hidden overflow-y-auto"
      >
        <FieldGroup className="min-w-0 gap-4">
          {options.map((option) => {
            const Icon = /effort|reason/i.test(`${option.id} ${option.label}`)
              ? BrainIcon
              : GaugeIcon;
            const id = `composer-option-${option.id}`;
            return (
              <Field
                key={option.id}
                orientation="horizontal"
                data-disabled={optionsDisabled}
                title={locked ?? undefined}
              >
                <FieldLabel htmlFor={id}>
                  <Icon />
                  {option.label}
                </FieldLabel>
                {option.type === "boolean" ? (
                  <Switch
                    id={id}
                    checked={values[option.id] === true}
                    disabled={optionsDisabled}
                    onCheckedChange={(value) => setOption(option.id, value)}
                  />
                ) : option.options.length <= 2 ? (
                  <ToggleGroup
                    type="single"
                    variant="selection"
                    size="sm"
                    value={String(values[option.id] ?? "")}
                    disabled={optionsDisabled}
                    aria-label={option.label}
                    className="shrink-0"
                    onValueChange={(value) => {
                      if (value) setOption(option.id, value);
                    }}
                  >
                    {option.options.map((choice) => (
                      <ToggleGroupItem
                        key={choice.id}
                        value={choice.id}
                        title={choice.description ?? undefined}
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
                    <SelectTrigger
                      id={id}
                      size="sm"
                      aria-label={option.label}
                      className="w-36 shrink-0"
                    >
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
              </Field>
            );
          })}
          {accessModes.length > 0 && (
            <>
              {options.length > 0 && <Separator />}
              <Field
                orientation="horizontal"
                data-disabled={optionsDisabled}
                title={locked ?? undefined}
              >
                <FieldLabel htmlFor="composer-access">
                  <ShieldCheckIcon />
                  Access
                </FieldLabel>
                <Select
                  value={accessValue ?? ""}
                  disabled={optionsDisabled}
                  onValueChange={setAccess}
                >
                  <SelectTrigger
                    id="composer-access"
                    size="sm"
                    aria-label="Execution access"
                    className="w-36 shrink-0"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {accessModes.map((mode) => {
                        const Icon = runtimeModeConfig[mode]?.icon;
                        return (
                          <SelectItem
                            key={mode}
                            value={mode}
                            title={runtimeModeConfig[mode]?.description}
                          >
                            {Icon && <Icon />}
                            {runtimeModeLabel(mode)}
                          </SelectItem>
                        );
                      })}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </>
          )}
          <Separator />
          <Field orientation="horizontal" data-disabled={busy !== null}>
            <FieldLabel htmlFor="composer-hapstack">
              <img src="/assets/brands/hapstack.png" alt="" className="size-5 object-contain" />
              Hapstack
            </FieldLabel>
            <Switch
              id="composer-hapstack"
              checked={workflow.value}
              disabled={busy !== null}
              onCheckedChange={setHapstack}
            />
          </Field>
          {saving && (
            <p role="status" className="text-ui-xs text-muted-foreground">
              Saving changes…
            </p>
          )}
          {canReconcile && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy !== null || saving}
              onClick={() => void reconcile()}
            >
              <RefreshCwIcon />
              Reconcile with T3
            </Button>
          )}
        </FieldGroup>
      </PopoverContent>
    </Popover>
  );
}
