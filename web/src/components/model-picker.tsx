import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, StarIcon } from "lucide-react";

import { post, providerName, type Provider, type TotState } from "@/lib/api";
import { useMeta, useChatModelMeta } from "@/state/selectors";
import type { Meta } from "@/state/tot-store";
import { cn } from "@/lib/utils";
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
  onError: (message: string) => void;
  onChanged: () => void;
  locked?: string | null;
  size?: "sm" | "default";
  className?: string;
  id?: string;
};

function modelPickerSources(
  state: Pick<Meta, "discovery" | "selection">,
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
    railProvider ?? (known ? selection?.providerId : ready[0]?.providerInstanceId) ?? null;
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
    label: modelPickerLabel(known, activeModel, selection, ready.length),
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
  return "No ready models in T3";
}

function modelPickerDisabled(
  saving: boolean,
  locked: string | null | undefined,
  readyCount: number,
) {
  return saving || Boolean(locked) || readyCount === 0;
}

function savedFavorites(models: { providerId: string; modelId: string }[] | null | undefined) {
  return models ?? [];
}

function ModelPickerButton({
  id,
  size,
  className,
  disabled,
  saving,
  known,
  driverKind,
  label,
  ...triggerProps
}: ComponentProps<typeof Button> & {
  size: "sm" | "default";
  saving: boolean;
  known: boolean;
  driverKind?: string | null;
  label: string;
}) {
  return (
    <Button
      {...triggerProps}
      type="button"
      id={id}
      variant="ghost"
      size={size}
      disabled={disabled}
      aria-label={`Model that leads Tot: ${label}`}
      className={cn("min-w-0 justify-start gap-1.5", className)}
    >
      {saving ? (
        <Spinner />
      ) : (
        known && <ProviderIcon driverKind={driverKind} className="size-3.5" />
      )}
      <span className="truncate">{label}</span>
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
          ? `${selection.modelId} · ${selection.effort} · ${selection.serviceTier}`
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
  locked,
  size = "sm",
  className,
  id,
}: ModelPickerProps) {
  const { saved } = usePreferences();
  const state = useChatModelMeta();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [favoriting, setFavoriting] = useState(false);
  const [query, setQuery] = useState("");
  const [railProvider, setRailProvider] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const {
    providers,
    selection,
    ready,
    activeProvider,
    known,
    shownProviderId,
    shownProvider,
    label,
  } = modelPickerSources(state, railProvider);
  const favorites = savedFavorites(saved.favoriteModels);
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
    setOpen(false);
    if (
      entry.provider.providerInstanceId === selection?.providerId &&
      entry.id === selection?.modelId
    )
      return;
    setSaving(true);
    try {
      // Options are omitted so the backend applies the new model's own advertised defaults.
      await post(
        state.coordinator?.backend === "tot-t3" ? "/api/chat/selection" : "/api/selection",
        { providerId: entry.provider.providerInstanceId, modelId: entry.id },
      );
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not change the model.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleFavorite(entry: Entry) {
    if (favoriting) return;
    const providerId = entry.provider.providerInstanceId;
    const present = favoriteKeys.has(key(providerId, entry.id));
    setFavoriting(true);
    try {
      await post("/api/preferences", {
        ...saved,
        favoriteModels: present
          ? favorites.filter((f) => f.providerId !== providerId || f.modelId !== entry.id)
          : [...favorites, { providerId, modelId: entry.id }],
      });
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not save the favorite.");
    } finally {
      setFavoriting(false);
    }
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setQuery("");
      setRailProvider(null);
      if (state.coordinator?.backend === "tot-t3") {
        void post<{ sourceError?: string }>("/api/chat/catalog", {})
          .then((catalog) => {
            onChanged();
            if (catalog.sourceError) onError(catalog.sourceError);
          })
          .catch((error) =>
            onError(error instanceof Error ? error.message : "Could not refresh T3 providers."),
          );
      }
    }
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
      label={label}
    />
  );

  const row = (entry: Entry, showProvider: boolean) => {
    const selected =
      entry.provider.providerInstanceId === selection?.providerId &&
      entry.id === selection?.modelId;
    return (
      <CommandItem
        key={key(entry.provider.providerInstanceId, entry.id)}
        value={key(entry.provider.providerInstanceId, entry.id)}
        data-checked={selected}
        onSelect={() => void choose(entry)}
        className="gap-2.5 py-2 [&>svg:last-child]:hidden"
      >
        {showProvider && (
          <ProviderIcon driverKind={entry.provider.driverKind} className="size-3.5" />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{entry.name}</span>
          {(showProvider || entry.name !== entry.id) && (
            <span className="truncate text-xs text-muted-foreground">
              {showProvider ? providerName(entry.provider) : entry.id}
            </span>
          )}
        </span>
        <span className="flex w-4 shrink-0 justify-center">
          {selected && <CheckIcon className="size-3.5" />}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled={favoriting}
          aria-label={`${favoriteKeys.has(key(entry.provider.providerInstanceId, entry.id)) ? "Unfavorite" : "Favorite"} ${entry.name}`}
          aria-pressed={favoriteKeys.has(key(entry.provider.providerInstanceId, entry.id))}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            void toggleFavorite(entry);
          }}
        >
          <StarIcon
            className={
              favoriteKeys.has(key(entry.provider.providerInstanceId, entry.id))
                ? "fill-current text-primary"
                : "text-muted-foreground"
            }
          />
        </Button>
      </CommandItem>
    );
  };

  return (
    // A turn that starts while the list is open locks the model, so the list closes with it.
    <Popover open={open && !locked} onOpenChange={onOpenChange}>
      <ModelPickerTrigger locked={locked} trigger={trigger} />
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className="flex h-[min(22rem,var(--radix-popover-content-available-height))] w-[min(23rem,calc(100vw-1rem))] flex-row gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <nav
          aria-label="Providers"
          className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r bg-muted/40 py-2"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Favorite models"
                aria-pressed={shownProviderId === "__favorites__"}
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  shownProviderId === "__favorites__" &&
                    "bg-background shadow-xs ring-1 ring-border",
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
          {providers.map((provider) => {
            const isShown = !results && provider.providerInstanceId === shownProviderId;
            const readyNow = isReady(provider);
            return (
              <Tooltip key={provider.providerInstanceId}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={isShown}
                    aria-label={
                      readyNow
                        ? providerName(provider)
                        : `${providerName(provider)}, not ready in T3`
                    }
                    disabled={!readyNow}
                    onClick={() => {
                      setRailProvider(provider.providerInstanceId);
                      setQuery("");
                      inputRef.current?.focus();
                    }}
                    className={cn(
                      "relative flex size-8 items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-35",
                      isShown && "bg-background shadow-xs ring-1 ring-border",
                    )}
                  >
                    <ProviderIcon driverKind={provider.driverKind} />
                    {isShown && (
                      <span
                        className="absolute top-1/2 -right-2 h-4 w-0.5 -translate-y-1/2 rounded-l-full bg-primary"
                        aria-hidden
                      />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">
                  {readyNow ? providerName(provider) : `${providerName(provider)}: not ready in T3`}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>
        <Command shouldFilter={false} className="min-w-0 flex-1 rounded-none! bg-transparent">
          <CommandInput
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            placeholder="Search models…"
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
      </PopoverContent>
    </Popover>
  );
}
