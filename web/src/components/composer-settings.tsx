import { useState } from "react";
import { RefreshCwIcon, SettingsIcon } from "lucide-react";

import { post, type ModelOption, type ModelOptionValues, type TotState } from "@/lib/api";
import { InputGroupButton } from "@/components/ui/input-group";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

function settingsStatus(
  selection: TotState["selection"],
  model: { options?: ModelOption[] } | undefined,
  optionCount: number,
  locked: string | null,
) {
  if (!selection) return "Choose a lead model to see its settings.";
  if (!model) return "T3 is not advertising this model right now.";
  if (optionCount) return locked ?? "Applies to new requests.";
  return "T3 offers no adjustable settings for this model.";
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
  const status = coordinator
    ? "Tot chat uses its own saved model and access policy. Project tools connect separately through T3."
    : settingsStatus(selection, model, options.length, locked);
  // Settings menus stay open after a choice so the result is visible.
  const keepOpen = (event: Event) => event.preventDefault();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton size="icon-sm" className="rounded-full" aria-label="Composer settings">
          <SettingsIcon />
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-72 max-w-[calc(100vw-1rem)] max-h-[min(30rem,var(--radix-dropdown-menu-content-available-height))]"
      >
        <DropdownMenuLabel className="flex flex-col gap-0.5 py-1.5">
          <span className="text-sm font-medium text-foreground">
            {coordinator
              ? (coordinator.catalog?.models.find(
                  (model) => model.id === coordinator.selection?.modelId,
                )?.label ?? coordinator.selection?.modelId)
              : selection
                ? selection.modelTitle
                : "No lead model"}
          </span>
          <span className="text-xs font-normal text-muted-foreground">{status}</span>
        </DropdownMenuLabel>
        {options.map((option) => (
          <DropdownMenuGroup key={option.id}>
            <DropdownMenuSeparator />
            {option.type === "boolean" ? (
              <DropdownMenuCheckboxItem
                checked={values[option.id] === true}
                disabled={optionsDisabled}
                onSelect={keepOpen}
                onCheckedChange={(checked) => void setOption(option.id, checked === true)}
              >
                <ItemText
                  label={option.label}
                  hint={values[option.id] === undefined ? "T3 default" : undefined}
                  description={option.description}
                />
              </DropdownMenuCheckboxItem>
            ) : (
              <>
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                  {option.label}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={typeof values[option.id] === "string" ? (values[option.id] as string) : ""}
                  onValueChange={(value) => void setOption(option.id, value)}
                >
                  {option.options.map((choice) => (
                    <DropdownMenuRadioItem
                      key={choice.id}
                      value={choice.id}
                      disabled={optionsDisabled}
                      onSelect={keepOpen}
                    >
                      <ItemText
                        label={choice.label}
                        hint={choice.isDefault ? "default" : undefined}
                        description={choice.description}
                      />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
          </DropdownMenuGroup>
        ))}
        {accessModes.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex flex-col gap-0.5 text-xs font-normal text-muted-foreground">
              Execution access
              <span className="opacity-80">
                Applies from the next request. Consequential actions still need your approval.
              </span>
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={access ?? ""}
              onValueChange={(mode) => void setAccess(mode)}
            >
              {accessModes.map((mode) => {
                const Icon = runtimeModeConfig[mode]?.icon;
                return (
                  <DropdownMenuRadioItem
                    key={mode}
                    value={mode}
                    disabled={optionsDisabled}
                    onSelect={keepOpen}
                  >
                    {Icon && <Icon className="self-start mt-0.5" />}
                    <ItemText
                      label={runtimeModeLabel(mode)}
                      hint={mode === ceiling ? "connection default" : undefined}
                      description={runtimeModeConfig[mode]?.description}
                    />
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={saved.hapstack}
          disabled={busy !== null}
          onSelect={keepOpen}
          onCheckedChange={(checked) => void setHapstack(checked === true)}
        >
          <ItemText
            label="Hapstack"
            description="Makes engineering workflow guidance available when relevant."
          />
        </DropdownMenuCheckboxItem>
        {canReconcile && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy !== null} onSelect={() => void reconcile()}>
              <RefreshCwIcon />
              <ItemText
                label="Reconcile with T3"
                description="Re-read the current work's state from T3."
              />
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Opacity, not a muted color, keeps the hierarchy when the menu item's focus color applies.
function ItemText({
  label,
  hint,
  description,
}: {
  label: string;
  hint?: string;
  description?: string | null;
}) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>
        {label}
        {hint && <span className="opacity-60"> {hint}</span>}
      </span>
      {description && <span className="text-xs opacity-65">{description}</span>}
    </span>
  );
}
