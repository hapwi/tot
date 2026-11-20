import { compactModelLabel } from "@/lib/model-label";
import { selectionValues } from "@/lib/model-options";
import { useEffect, useRef, useState } from "react";
import { holdComposerPopup } from "@/lib/composer-overlay";
import { RefreshCwIcon, SlidersHorizontalIcon } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";

import { post } from "@/lib/api";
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
import { Button } from "@/components/ui/button";
import { usePreferences } from "@/components/preferences";
import { useChatModelMeta } from "@/state/selectors";
import { allowedRuntimeModes, runtimeModeConfig, runtimeModeLabel } from "@/lib/runtime-modes";

type ComposerSettingsProps = {
  /** Why model options cannot change right now, or null when they can. */
  locked: string | null;
  inline?: boolean;
  dockedEffort?: boolean;
  triggerLabel?: string;
  /** Offers Reconcile when there is live or failed work to compare against T3. */
  canReconcile?: boolean;
  onError: (message: string) => void;
  onChanged: () => void;
};

export function ComposerSettings({
  locked,
  inline = false,
  dockedEffort = false,
  triggerLabel,
  canReconcile,
  onError,
  onChanged,
}: ComposerSettingsProps) {
  return (
    <ComposerSettingsContent
      {...useComposerSettingsController({
        locked,
        inline,
        dockedEffort,
        triggerLabel,
        canReconcile,
        onError,
        onChanged,
      })}
    />
  );
}

function useComposerSettingsController({
  locked,
  inline = false,
  dockedEffort = false,
  triggerLabel,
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
  const accessModes = deriveComposerSettingsControllerAccessModes(
    coordinator,
    selection,
    provider,
    state,
    ceiling,
  );
  const access = selection?.runtimeMode ?? ceiling;
  const options = deriveComposerSettingsControllerOptions(coordinator, model);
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
  const reasoning = options.find((option) => /effort|reason/i.test(`${option.id} ${option.label}`));
  const reasoningLabel = deriveComposerSettingsControllerReasoningLabel(
    dockedEffort,
    reasoning,
    values,
  );
  const content = (
    <>
      <ComposerSettingsControllerHeader sectionState={{ provider, model }} />
      {locked && (
        <p className="mx-3 mt-2 rounded-md bg-muted px-2 py-1.5 text-xs leading-snug text-muted-foreground">
          {locked}
        </p>
      )}
      <div className={inline ? "flex flex-col gap-0 px-3 pb-2" : "flex flex-col gap-4 p-3"}>
        {options
          .filter((option) => !dockedEffort || option !== reasoning)
          .map((option) => {
            const id = `composer-option-${option.id}`;
            return (
              <section
                key={option.id}
                className={
                  inline
                    ? "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 border-b border-border/60 py-2.5"
                    : "flex flex-col gap-2"
                }
              >
                <label htmlFor={id} className="text-xs font-medium text-foreground">
                  {option.label}
                </label>
                {option.type === "boolean" ? (
                  <Switch
                    id={id}
                    checked={values[option.id] === true}
                    disabled={optionsDisabled}
                    onCheckedChange={(value) => setOption(option.id, value)}
                  />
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
                      className={
                        inline
                          ? "w-full min-w-0 justify-between gap-1 rounded-md border-transparent bg-muted px-2 text-xs font-medium text-foreground disabled:opacity-80"
                          : "w-full text-xs"
                      }
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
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
              </section>
            );
          })}
        {accessModes.length > 0 && (
          <section
            aria-label="Access"
            className={
              inline
                ? "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 border-b border-border/60 py-2.5"
                : "flex flex-col gap-2"
            }
          >
            <label htmlFor="composer-access" className="text-xs font-medium text-foreground">
              Access
            </label>
            <Select value={accessValue ?? ""} disabled={optionsDisabled} onValueChange={setAccess}>
              <SelectTrigger
                id="composer-access"
                size="sm"
                aria-label="Execution access"
                className={
                  inline
                    ? "w-full min-w-0 justify-between gap-1 rounded-md border-transparent bg-muted px-2 text-xs font-medium text-foreground disabled:opacity-80"
                    : "w-full text-xs"
                }
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {accessModes.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {runtimeModeLabel(mode)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {accessValue && (
              <p className="col-span-full text-xs leading-relaxed text-muted-foreground">
                {runtimeModeConfig[accessValue]?.description}
              </p>
            )}
          </section>
        )}
        <section aria-label="Workflow" className={inline ? "py-3" : "border-t border-border pt-3"}>
          <label
            htmlFor="composer-hapstack"
            className="flex items-center justify-between gap-3 text-xs"
          >
            <span className="flex items-center gap-2">
              <img src="/assets/brands/hapstack.png" alt="" className="size-4 object-contain" />
              Hapstack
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
          <ComposerSettingsControllerDetails
            sectionState={{ saving, canReconcile, busy, reconcile }}
          />
        )}
      </div>
    </>
  );

  return {
    accessValue,
    changeOpen,
    content,
    dockedEffort,
    inline,
    open,
    reasoningLabel,
    triggerLabel,
  };
}

function ComposerSettingsContent({
  accessValue,
  changeOpen,
  content,
  dockedEffort,
  inline,
  open,
  reasoningLabel,
  triggerLabel,
}: ReturnType<typeof useComposerSettingsController>) {
  if (inline)
    return (
      <div className="min-h-0" data-composer-controls>
        {content}
      </div>
    );
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <InputGroupButton
          size="icon-sm"
          className="w-auto gap-1.5 rounded-md px-1.5 text-xs font-normal"
          aria-label="Run settings"
          title="Run settings"
        >
          <SlidersHorizontalIcon />
          {(triggerLabel || !dockedEffort) && (
            <span>
              {triggerLabel ??
                ([reasoningLabel, accessValue && runtimeModeLabel(accessValue)]
                  .filter(Boolean)
                  .join(" · ") ||
                  "Settings")}
            </span>
          )}
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        aria-label="Run settings"
        className="w-[min(22rem,calc(100vw-1rem))] max-h-[var(--radix-popover-content-available-height)] gap-0 overflow-x-hidden overflow-y-auto p-0"
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

function deriveComposerSettingsControllerReasoningLabel(
  dockedEffort: boolean,
  reasoning: import("@/lib/api").ModelOption | undefined,
  values: import("@/lib/api").ModelOptionValues,
): string | undefined {
  return !dockedEffort && reasoning?.type === "select"
    ? reasoning.options.find((choice) => choice.id === values[reasoning.id])?.label
    : undefined;
}

function deriveComposerSettingsControllerOptions(
  coordinator: import("@/lib/api").CoordinatorStatus | null,
  model: import("@/lib/api").Model | undefined,
): import("@/lib/api").ModelOption[] {
  return coordinator ? [] : (model?.options ?? []);
}

function deriveComposerSettingsControllerAccessModes(
  coordinator: import("@/lib/api").CoordinatorStatus | null,
  selection: import("@/lib/api").Selection | null,
  provider: import("@/lib/api").Provider | undefined,
  state: import("../state/tot-store").Meta,
  ceiling: string | undefined,
): string[] {
  return !coordinator && selection
    ? allowedRuntimeModes(
        provider?.runtimeModes,
        state.coordinator?.backend === "tot-t3" ? undefined : ceiling,
      )
    : [];
}

function ComposerSettingsControllerHeader({
  sectionState,
}: {
  sectionState: {
    provider: import("@/lib/api").Provider | undefined;
    model: import("@/lib/api").Model | undefined;
  };
}) {
  const { provider, model } = sectionState;
  return (
    <header className="flex items-center gap-2 border-b px-3 py-3">
      {provider ? (
        <ProviderIcon driverKind={provider.driverKind} />
      ) : (
        <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
      )}
      <span className="truncate text-sm font-medium">
        {compactModelLabel(model?.label ?? model?.id ?? "Conversation controls")}
      </span>
    </header>
  );
}

function ComposerSettingsControllerDetails({
  sectionState,
}: {
  sectionState: {
    saving: boolean;
    canReconcile: Parameters<typeof useComposerSettingsController>[0]["canReconcile"];
    busy: string | null;
    reconcile: () => Promise<void>;
  };
}) {
  const { saving, canReconcile, busy, reconcile } = sectionState;
  return (
    <div className="flex flex-col items-start gap-2">
      {saving && (
        <p role="status" className="text-xs text-muted-foreground">
          Saving…
        </p>
      )}
      {canReconcile && (
        <Button
          variant="ghost"
          size="xs"
          className="-ml-2 text-muted-foreground"
          disabled={busy !== null || saving}
          onClick={() => void reconcile()}
        >
          <RefreshCwIcon />
          Reconcile activity
        </Button>
      )}
    </div>
  );
}
