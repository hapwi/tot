import { useEffect, useRef, useState } from "react";
import { holdComposerPopup } from "@/lib/composer-overlay";
import {
  CheckIcon,
  GaugeIcon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldCheckIcon,
  ZapIcon,
} from "@/components/icons";

import { post, type ModelOption, type ModelOptionValues } from "@/lib/api";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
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
  const values = selectionValues(options, selection?.options);

  async function setOption(id: string, value: string | boolean) {
    if (!selection) return;
    setBusy(id);
    try {
      await post(
        state.coordinator?.backend === "tot-t3" ? "/api/chat/selection" : "/api/selection",
        {
          providerId: selection.providerId,
          modelId: selection.modelId,
          options: { ...values, [id]: value },
        },
      );
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not change the model setting.");
    } finally {
      setBusy(null);
    }
  }

  async function setAccess(runtimeMode: string) {
    if (!selection) return;
    setBusy("runtimeMode");
    try {
      await post(
        state.coordinator?.backend === "tot-t3" ? "/api/chat/selection" : "/api/selection",
        {
          providerId: selection.providerId,
          modelId: selection.modelId,
          options: values,
          runtimeMode,
        },
      );
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not change execution access.");
    } finally {
      setBusy(null);
    }
  }

  // Sends the saved preferences, never an unsaved preview from the settings dialog.
  async function setHapstack(hapstack: boolean) {
    setBusy("hapstack");
    try {
      await post("/api/preferences", { ...saved, hapstack });
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Hapstack setting was not saved.");
    } finally {
      setBusy(null);
    }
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
        className="w-72 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-x-hidden overflow-y-auto"
      >
        <FieldGroup className="min-w-0 gap-3">
          {options.map((option) => {
            const Icon = /effort|reason/i.test(`${option.id} ${option.label}`)
              ? GaugeIcon
              : ZapIcon;
            return option.type === "boolean" ? (
              <Field key={option.id} orientation="horizontal" data-disabled={optionsDisabled}>
                <FieldLabel htmlFor={`composer-option-${option.id}`}>
                  <Icon />
                  {option.label}
                </FieldLabel>
                <Switch
                  id={`composer-option-${option.id}`}
                  checked={values[option.id] === true}
                  disabled={optionsDisabled}
                  onCheckedChange={(value) => void setOption(option.id, value)}
                />
              </Field>
            ) : (
              <FieldSet
                key={option.id}
                className="min-w-0 gap-1"
                disabled={optionsDisabled}
                title={locked ?? undefined}
              >
                <FieldLegend variant="label">
                  <span className="flex items-center gap-2">
                    <Icon className="size-4" />
                    {option.label}
                  </span>
                </FieldLegend>
                <ToggleGroup
                  type="single"
                  variant="selection"
                  size="sm"
                  value={String(values[option.id] ?? "")}
                  disabled={optionsDisabled}
                  aria-label={option.label}
                  onValueChange={(value) => {
                    if (value) void setOption(option.id, value);
                  }}
                  className={
                    option.options.length > 4
                      ? "grid w-full grid-cols-3"
                      : "grid w-full grid-cols-2"
                  }
                >
                  {option.options.map((choice) => (
                    <ToggleGroupItem
                      key={choice.id}
                      value={choice.id}
                      title={choice.description ?? undefined}
                      className="min-w-0 px-1"
                    >
                      {choice.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </FieldSet>
            );
          })}
          {accessModes.length > 0 && (
            <>
              {options.length > 0 && <Separator />}
              <FieldSet
                className="min-w-0 gap-1"
                disabled={optionsDisabled}
                title={locked ?? undefined}
              >
                <FieldLegend variant="label">
                  <span className="flex items-center gap-2">
                    <ShieldCheckIcon className="size-4" />
                    Execution access
                  </span>
                </FieldLegend>
                <ToggleGroup
                  type="single"
                  variant="selection"
                  orientation="vertical"
                  size="sm"
                  value={access ?? ""}
                  disabled={optionsDisabled}
                  aria-label="Execution access"
                  className="w-full items-stretch"
                  onValueChange={(mode) => {
                    if (mode) void setAccess(mode);
                  }}
                >
                  {accessModes.map((mode) => {
                    const Icon = runtimeModeConfig[mode]?.icon;
                    return (
                      <ToggleGroupItem
                        key={mode}
                        value={mode}
                        className="justify-start gap-2"
                        title={runtimeModeConfig[mode]?.description}
                      >
                        {Icon && <Icon className="size-4" />}
                        {runtimeModeLabel(mode)}
                        {access === mode && <CheckIcon className="ml-auto size-3.5" aria-hidden />}
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
              </FieldSet>
            </>
          )}
          <Separator />
          <Field orientation="horizontal" data-disabled={busy !== null}>
            <FieldLabel htmlFor="composer-hapstack">
              <img src="/assets/brands/hapstack.png" alt="" className="size-6 object-contain" />
              Hapstack
            </FieldLabel>
            <Switch
              id="composer-hapstack"
              checked={saved.hapstack}
              disabled={busy !== null}
              onCheckedChange={(checked) => void setHapstack(checked)}
            />
          </Field>
          {canReconcile && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy !== null}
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
