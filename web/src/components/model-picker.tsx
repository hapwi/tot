import { useModelEffort } from "@/components/model-effort";
import { ComposerSettings } from "@/components/composer-settings";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { CheckIcon, ChevronDownIcon, StarIcon } from "@/components/icons";
import { machineStorageKey } from "@/lib/machines";
import { compactModelLabel } from "@/lib/model-label";

import { post, providerName, type Provider, type TotState } from "@/lib/api";
import { useMeta, useChatModelMeta } from "@/state/selectors";
import type { Meta } from "@/state/tot-store";
import { cn } from "@/lib/utils";
import { holdComposerPopup } from "@/lib/composer-overlay";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ProviderIcon } from "@/components/provider-icon";
import { usePreferences } from "@/components/preferences";

// Layout and search follow T3 Code's picker (https://github.com/pingdotgg/t3code, MIT License,
// Copyright (c) 2026 T3 Tools Inc.) apps/web/src/components/chat/{ProviderModelPicker,ModelPickerContent,
// ModelPickerSidebar}.tsx and modelPickerSearch.ts at 130f4a2457172eb62bfd53ae9f5fa16cae8be5d5: a provider
// rail beside a searchable list, where typing ranks models across every ready provider.

type Entry = { provider: Provider; id: string; name: string };
type Favorite = { providerId: string; modelId: string };
type Selection = TotState["selection"];

const isReady = (p: Provider) => p.canRunChildTask && p.models.length > 0;
const key = (providerId: string, modelId: string) =>
  `${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`;
const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[\s_\-./]+/g, " ")
    .trim();

// Lower is better; null means no match. Every token must match some field, as in T3's ranking.
function score(entry: Entry, query: string): number | null {
  const tokens = normalize(query).split(" ").filter(Boolean);
  if (!tokens.length) return 0;
  if (normalize(entry.name) === tokens.join(" ")) return -1000;
  const fields = [
    entry.name,
    entry.id,
    providerName(entry.provider),
    entry.provider.driverKind,
  ].map(normalize);
  let total = 0;
  for (const token of tokens) {
    let best: number | null = null;
    fields.forEach((field, index) => {
      const base = index * 10;
      const words = field.split(" ");
      const s =
        field === token
          ? base
          : field.startsWith(token)
            ? base + 2
            : words.some((w) => w.startsWith(token))
              ? base + 4
              : field.includes(token)
                ? base + 6
                : null;
      if (s !== null && (best === null || s < best)) best = s;
    });
    if (best === null) return null;
    total += best;
  }
  return total;
}

type ModelPickerProps = {
  composer?: boolean;
  onError: (message: string) => void;
  onChanged: () => void;
  locked?: string | null;
  settingsLocked?: string | null;
  canReconcile?: boolean;
  size?: "sm" | "default";
  className?: string;
  id?: string;
};

function modelPickerSources(
  state: Pick<Meta, "discovery" | "selection" | "harnessPending">,
  railProvider: string | null,
) {
  const providers = state.discovery?.providers ?? [];
  const selection = state.selection;
  const ready = providers.filter(isReady);
  const activeProvider = providers.find(
    (provider) => provider.providerInstanceId === selection?.providerId,
  );
  const activeModel = activeProvider?.models.find((model) => model.id === selection?.modelId);
  const known = Boolean(activeProvider && isReady(activeProvider) && activeModel);
  const shownProviderId =
    railProvider === "__favorites__" || ready.some((p) => p.providerInstanceId === railProvider)
      ? railProvider
      : ((known ? selection?.providerId : ready[0]?.providerInstanceId) ?? null);
  const shownProvider = providers.find(
    (provider) => provider.providerInstanceId === shownProviderId,
  );
  return {
    providers,
    selection,
    ready,
    activeProvider,
    activeModel,
    known,
    shownProviderId,
    shownProvider,
    label:
      state.harnessPending && selection
        ? selection.modelTitle
        : modelPickerLabel(known, activeModel, selection, ready.length),
  };
}

function modelPickerLabel(
  known: boolean,
  activeModel: { id: string; label?: string | null } | undefined,
  selection: TotState["selection"],
  readyCount: number,
) {
  if (known && activeModel) return activeModel.label || activeModel.id;
  if (selection) return `${selection.modelTitle} (unavailable)`;
  if (readyCount) return "Choose a model";
  return "No ready models in Tot";
}

function modelPickerDisabled(
  saving: boolean,
  locked: string | null | undefined,
  readyCount: number,
) {
  return saving || Boolean(locked) || readyCount === 0;
}

function savedFavorites(models: Favorite[] | null | undefined) {
  return models ?? [];
}

const selectionKey = (selection: Selection | undefined) =>
  selection ? key(selection.providerId, selection.modelId) : "";
const favoritesKey = (favorites: Favorite[]) =>
  favorites.map((favorite) => key(favorite.providerId, favorite.modelId)).join(" ");

function ModelPickerButton({
  id,
  size,
  className,
  disabled,
  saving,
  known,
  driverKind,
  label,
  effortLabel,
  ...triggerProps
}: ComponentProps<typeof Button> & {
  size: "sm" | "default";
  saving: boolean;
  known: boolean;
  driverKind?: string | null;
  label: string;
  effortLabel?: string;
}) {
  return (
    <Button
      {...triggerProps}
      type="button"
      id={id}
      variant="ghost"
      size={size}
      disabled={disabled}
      aria-label={`Model that leads Tot: ${label}${effortLabel ? ` ${effortLabel}` : ""}`}
      // Saving keeps full opacity; the spinner already says the choice is on its way.
      className={cn("min-w-0 justify-start gap-1.5", saving && "disabled:opacity-100", className)}
    >
      {saving ? (
        <Spinner />
      ) : (
        known && <ProviderIcon driverKind={driverKind} className="size-3.5" />
      )}
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="truncate text-foreground/80">{label}</span>
        {effortLabel && <span className="shrink-0 text-muted-foreground/75">{effortLabel}</span>}
      </span>
      <ChevronDownIcon className="ml-auto opacity-60" />
    </Button>
  );
}

function ModelPickerTrigger({ locked, trigger }: { locked?: string | null; trigger: ReactNode }) {
  if (!locked) return <PopoverTrigger asChild>{trigger}</PopoverTrigger>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex min-w-0">
          {trigger}
        </span>
      </TooltipTrigger>
      <TooltipContent>{locked}</TooltipContent>
    </Tooltip>
  );
}

function ModelPickerResults({
  results,
  shownProviderId,
  favoriteEntries,
  shownProvider,
  row,
}: {
  results: Entry[] | null;
  shownProviderId: string | null;
  favoriteEntries: Entry[];
  shownProvider?: Provider;
  row: (entry: Entry, showProvider: boolean) => ReactNode;
}) {
  if (results) return <>{results.map((entry) => row(entry, true))}</>;
  if (shownProviderId === "__favorites__") {
    if (!favoriteEntries.length)
      return (
        <div className="px-5 py-8 text-center text-sm text-muted-foreground">
          Star models to keep your favorites together.
        </div>
      );
    return (
      <CommandGroup aria-label="Favorite models">
        {favoriteEntries.map((entry) => row(entry, true))}
      </CommandGroup>
    );
  }
  if (!shownProvider) return null;
  return (
    <CommandGroup aria-label={providerName(shownProvider)}>
      {shownProvider.models.map((model) =>
        row({ provider: shownProvider, id: model.id, name: model.label || model.id }, false),
      )}
    </CommandGroup>
  );
}

export function ModelPicker(props: ModelPickerProps) {
  const state = useMeta();
  if (state.coordinator?.backend === "tot-provider" || state.coordinator?.backend === "paused") {
    const selection = state.coordinator.selection;
    const label =
      state.coordinator.backend === "paused"
        ? "Coordinator paused"
        : selection
          ? `${compactModelLabel(selection.modelId)} ${selection.effort}`
          : "Coordinator choice required";
    return (
      <Button
        id={props.id}
        type="button"
        variant="ghost"
        size={props.size ?? "sm"}
        disabled
        aria-label={`Model that leads your Tot Bot: ${label}`}
        title="Coordinator setup is in Settings, Connection"
        className={cn("min-w-0 justify-start", props.className)}
      >
        <span className="truncate">{label}</span>
      </Button>
    );
  }
  return <LegacyModelPicker {...props} />;
}

function LegacyModelPicker({
  onError,
  onChanged,
  composer = false,
  locked,
  settingsLocked,
  canReconcile = false,
  size = "sm",
  className,
  id,
}: ModelPickerProps) {
  return (
    <LegacyModelPickerContent
      {...useLegacyModelPickerController({
        onError,
        onChanged,
        composer,
        locked,
        settingsLocked,
        canReconcile,
        size,
        className,
        id,
      })}
    />
  );
}

function useLegacyModelPickerController({
  onError,
  onChanged,
  composer = false,
  locked,
  settingsLocked,
  canReconcile = false,
  size = "sm",
  className,
  id,
}: ModelPickerProps) {
  const { saved } = usePreferences();
  const state = useChatModelMeta();
  const [open, setOpen] = useState(false);
  // Saves refresh the store without waiting for it, so a choice and a favorite show at once and give
  // way when the refreshed state differs from the one they were made over; otherwise the trigger
  // and stars would show the old value in between.
  const [pending, setPending] = useState<{ entry: Entry; from: string; posting: boolean } | null>(
    null,
  );
  const [pendingFavorites, setPendingFavorites] = useState<{
    from: string;
    models: Favorite[];
  } | null>(null);
  const favoriting = useRef(false);
  const [query, setQuery] = useState("");
  const [railProvider, setRailState] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const storedKey = selectionKey(state.selection);
  if (pending && pending.from !== storedKey) setPending(null);
  const choice = pending?.from === storedKey ? pending : null;
  const modelSaving = Boolean(choice?.posting);
  const { selection, ready, activeProvider, known, shownProviderId, shownProvider, label } =
    modelPickerSources(
      {
        discovery: state.discovery,
        harnessPending: state.harnessPending,
        selection: choice
          ? {
              ...state.selection,
              providerId: choice.entry.provider.providerInstanceId,
              providerTitle: providerName(choice.entry.provider),
              modelId: choice.entry.id,
              modelTitle: choice.entry.name,
              options: undefined,
            }
          : state.selection,
      },
      railProvider,
    );
  const selectedModel = activeProvider?.models.find((model) => model.id === selection?.modelId);
  const effort = useModelEffort(
    selection,
    selectedModel?.options ?? [],
    state.coordinator?.backend === "tot-t3",
    onChanged,
    onError,
  );
  const saving = modelSaving || effort.pending;
  const effortRef = useRef<HTMLDivElement>(null);
  const focusEffort = () =>
    requestAnimationFrame(() => {
      const input =
        effortRef.current?.querySelector<HTMLElement>('[role="combobox"]:not(:disabled)') ??
        effortRef.current?.querySelector<HTMLElement>("button:not(:disabled)");
      input?.focus();
    });
  const stored = savedFavorites(saved.favoriteModels);
  const storedFavoritesKey = favoritesKey(stored);
  if (pendingFavorites && pendingFavorites.from !== storedFavoritesKey) setPendingFavorites(null);
  const favorites =
    pendingFavorites?.from === storedFavoritesKey ? pendingFavorites.models : stored;
  const favoriteKeys = new Set(
    favorites.map((favorite) => key(favorite.providerId, favorite.modelId)),
  );

  const entries = useMemo(
    () =>
      ready.flatMap((provider) =>
        provider.models.map((m) => ({ provider, id: m.id, name: m.label || m.id })),
      ),
    [ready],
  );
  const favoriteEntries = entries.filter((entry) =>
    favoriteKeys.has(key(entry.provider.providerInstanceId, entry.id)),
  );
  const results = useMemo(() => {
    if (!query.trim()) return null;
    return entries
      .map((entry, order) => ({ entry, order, s: score(entry, query) }))
      .filter((r): r is { entry: Entry; order: number; s: number } => r.s !== null)
      .sort((a, b) => a.s - b.s || a.order - b.order)
      .map((r) => r.entry);
  }, [entries, query]);

  async function choose(entry: Entry) {
    if (!composer) setOpen(false);
    if (composer) focusEffort();
    if (
      entry.provider.providerInstanceId === selection?.providerId &&
      entry.id === selection?.modelId
    )
      return;
    const next = { entry, from: storedKey, posting: true };
    setPending(next);
    try {
      // Options are omitted so the backend applies the new model's own advertised defaults.
      await post(
        state.coordinator?.backend === "tot-t3" ? "/api/chat/selection" : "/api/selection",
        { providerId: entry.provider.providerInstanceId, modelId: entry.id },
      );
      setPending((current) => (current === next ? { ...next, posting: false } : current));
      onChanged();
      if (composer) focusEffort();
    } catch (e) {
      setPending((current) => (current === next ? null : current));
      onError(e instanceof Error ? e.message : "Could not change the model.");
    }
  }

  async function toggleFavorite(entry: Entry) {
    if (favoriting.current) return;
    const providerId = entry.provider.providerInstanceId;
    const present = favoriteKeys.has(key(providerId, entry.id));
    const models = present
      ? favorites.filter((f) => f.providerId !== providerId || f.modelId !== entry.id)
      : [...favorites, { providerId, modelId: entry.id }];
    const next = { from: storedFavoritesKey, models };
    favoriting.current = true;
    setPendingFavorites(next);
    try {
      await post("/api/preferences", { ...saved, favoriteModels: models });
      onChanged();
    } catch (e) {
      setPendingFavorites((current) => (current === next ? null : current));
      onError(e instanceof Error ? e.message : "Could not save the favorite.");
    } finally {
      favoriting.current = false;
    }
  }

  const railKey = machineStorageKey("tot.model-picker.section");
  function setRailProvider(id: string) {
    setRailState(id);
    try {
      localStorage.setItem(railKey, id);
    } catch {
      /* Storage can be unavailable. */
    }
  }

  function openList() {
    setOpen(true);
    setQuery("");
    try {
      setRailState(localStorage.getItem(railKey));
    } catch {
      /* Keep the in-memory choice. */
    }
    if (state.coordinator?.backend === "tot-t3") {
      void post<{ sourceError?: string }>("/api/chat/catalog", {})
        .then((catalog) => {
          onChanged();
          if (catalog.sourceError) onError(catalog.sourceError);
        })
        .catch((error) =>
          onError(error instanceof Error ? error.message : "Could not refresh Tot providers."),
        );
    }
  }

  // In the floating composer the list opens only once its native view has room for it, and keeps
  // that room while open; elsewhere it opens at once.
  const popup = useRef<{ release: () => void } | null>(null);
  const opening = useRef(0);
  const lockedNow = useRef(locked);
  useLayoutEffect(() => {
    lockedNow.current = locked;
  }, [locked]);
  const listOpen = open && !locked;
  useEffect(() => {
    if (!listOpen) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [listOpen]);
  useEffect(() => {
    if (!listOpen) return;
    return () => {
      popup.current?.release();
      popup.current = null;
    };
  }, [listOpen]);
  useEffect(
    () => () => {
      opening.current += 1;
      popup.current?.release();
    },
    [],
  );

  function onOpenChange(next: boolean) {
    if (!next) {
      opening.current += 1;
      popup.current?.release();
      popup.current = null;
      setOpen(false);
      return;
    }
    const request = ++opening.current;
    popup.current?.release();
    const hold = holdComposerPopup();
    popup.current = hold;
    if (!hold) {
      openList();
      return;
    }
    void hold.ready
      .then(() => {
        if (opening.current !== request) {
          hold.release();
          return;
        }
        if (lockedNow.current) {
          hold.release();
          popup.current = null;
        } else openList();
      })
      .catch(() => {
        hold.release();
        if (opening.current !== request) return;
        popup.current = null;
        if (!lockedNow.current) openList();
      });
  }

  const disabled = modelPickerDisabled(saving, locked, ready.length);
  const trigger = (
    <ModelPickerButton
      id={id}
      size={size}
      className={className}
      disabled={disabled}
      saving={saving}
      known={known}
      driverKind={activeProvider?.driverKind}
      label={compactModelLabel(label)}
      effortLabel={composer ? effort.label : undefined}
    />
  );

  const row = (entry: Entry, showProvider: boolean) => {
    const selected =
      entry.provider.providerInstanceId === selection?.providerId &&
      entry.id === selection?.modelId;
    const favorite = favoriteKeys.has(key(entry.provider.providerInstanceId, entry.id));
    return (
      <CommandItem
        key={key(entry.provider.providerInstanceId, entry.id)}
        value={key(entry.provider.providerInstanceId, entry.id)}
        data-current={selected || undefined}
        aria-current={selected || undefined}
        disabled={saving}
        onSelect={() => void choose(entry)}
        // Pointer and keyboard share cmdk's highlight; the current model keeps a check instead of a
        // fill, so the two never read alike. `--muted` is almost `--popover` in dark, hence foreground.
        className={cn(
          "group/model-row gap-2.5 py-2 data-selected:bg-foreground/[0.07] dark:data-selected:bg-foreground/10 [&>svg:last-child]:hidden",
          selected && "font-medium",
        )}
      >
        {showProvider && (
          <ProviderIcon driverKind={entry.provider.driverKind} className="size-3.5" />
        )}
        <span className="min-w-0 flex-1 truncate">{compactModelLabel(entry.name)}</span>
        {selected && (
          <span className="text-primary">
            <CheckIcon aria-hidden className="size-3.5" />
            <span className="sr-only">Current model</span>
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={`${favorite ? "Unfavorite" : "Favorite"} ${entry.name}`}
          aria-pressed={favorite}
          className={cn(
            "transition-opacity group-hover/model-row:opacity-100 group-focus-within/model-row:opacity-100 pointer-coarse:opacity-100",
            !favorite && "opacity-0",
          )}
          onPointerDown={(event) => event.stopPropagation()}
          // Keeps focus, and so arrow keys, in the search field.
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            void toggleFavorite(entry);
          }}
        >
          <StarIcon className={favorite ? "fill-current text-primary" : "text-muted-foreground"} />
        </Button>
      </CommandItem>
    );
  };

  return {
    canReconcile,
    composer,
    effortRef,
    favoriteEntries,
    focusEffort,
    inputRef,
    listOpen,
    locked,
    onChanged,
    onError,
    onOpenChange,
    query,
    ready,
    results,
    row,
    selection,
    setQuery,
    setRailProvider,
    settingsLocked,
    shownProvider,
    shownProviderId,
    trigger,
  };
}

function LegacyModelPickerContent({
  canReconcile,
  composer,
  effortRef,
  favoriteEntries,
  focusEffort,
  inputRef,
  listOpen,
  locked,
  onChanged,
  onError,
  onOpenChange,
  query,
  ready,
  results,
  row,
  selection,
  setQuery,
  setRailProvider,
  settingsLocked,
  shownProvider,
  shownProviderId,
  trigger,
}: ReturnType<typeof useLegacyModelPickerController>) {
  return (
    // A turn that starts while the list is open locks the model, so the list closes with it.
    <Popover open={listOpen} onOpenChange={onOpenChange}>
      <ModelPickerTrigger locked={locked} trigger={trigger} />
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className={cn(
          "flex h-[min(22rem,var(--radix-popover-content-available-height))] flex-row gap-0 overflow-hidden p-0",
          composer ? "w-[min(34rem,calc(100vw-1rem))]" : "w-[min(23rem,calc(100vw-1rem))]",
        )}
        onKeyDown={(event) => {
          if (!composer) return;
          if (
            event.key === "ArrowRight" &&
            inputRef.current === event.target &&
            inputRef.current.selectionStart === query.length
          ) {
            event.preventDefault();
            focusEffort();
          } else if (
            event.key === "ArrowLeft" &&
            effortRef.current?.contains(event.target as Node)
          ) {
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <nav
          aria-label="Providers"
          className="flex w-10 shrink-0 sm:w-12 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto border-r bg-muted/40 py-2"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Favorite models"
                aria-pressed={shownProviderId === "__favorites__"}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring",
                  shownProviderId === "__favorites__" &&
                    "bg-background shadow-xs ring-1 ring-border hover:bg-background",
                )}
                onClick={() => {
                  setRailProvider("__favorites__");
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                <StarIcon className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">Favorites</TooltipContent>
          </Tooltip>
          <div className="my-1 h-px w-5 shrink-0 bg-border" />
          {ready.map((provider) => {
            const isShown = !results && provider.providerInstanceId === shownProviderId;
            return (
              <Tooltip key={provider.providerInstanceId}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={isShown}
                    aria-label={providerName(provider)}
                    onClick={() => {
                      setRailProvider(provider.providerInstanceId);
                      setQuery("");
                      inputRef.current?.focus();
                    }}
                    className={cn(
                      "relative flex size-8 items-center justify-center rounded-lg outline-none hover:bg-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50",
                      isShown && "bg-background shadow-xs ring-1 ring-border hover:bg-background",
                    )}
                  >
                    <ProviderIcon driverKind={provider.driverKind} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">{providerName(provider)}</TooltipContent>
              </Tooltip>
            );
          })}
        </nav>
        {/* Opens highlighting the current model, not whichever row cmdk would pick first. */}
        <Command
          shouldFilter={false}
          defaultValue={selectionKey(selection) || undefined}
          className="min-w-0 flex-1 rounded-none! bg-transparent"
        >
          <CommandInput
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            placeholder="Find a model"
          />
          <CommandList className="max-h-none flex-1">
            <CommandEmpty>No models found</CommandEmpty>
            <ModelPickerResults
              results={results}
              shownProviderId={shownProviderId}
              favoriteEntries={favoriteEntries}
              shownProvider={shownProvider}
              row={row}
            />
          </CommandList>
        </Command>
        {composer && (
          <section
            ref={effortRef}
            className="w-[40%] max-w-56 shrink-0 overflow-y-auto overscroll-contain border-l bg-muted/25"
            aria-label="Conversation controls"
          >
            <ComposerSettings
              inline
              locked={settingsLocked === undefined ? (locked ?? null) : settingsLocked}
              canReconcile={canReconcile}
              onError={onError}
              onChanged={onChanged}
            />
          </section>
        )}
      </PopoverContent>
    </Popover>
  );
}
