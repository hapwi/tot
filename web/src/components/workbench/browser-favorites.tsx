import { useId, useState, useSyncExternalStore, type FormEvent } from "react";
import { StarIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroupButton } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { machineStorageKey, subscribeMachines } from "@/lib/machines";

/** A page the user pinned to the new-tab page. Local to this device and Tot machine. */
export type Favorite = { url: string; title: string; favicon?: string };

const favoritesKey = () => machineStorageKey("tot:browser-favorites:v1");
const listeners = new Set<() => void>();
let cache: { raw: string | null; key: string; value: Favorite[] } | null = null;

const web = (url: string) => /^https?:\/\//i.test(url);

function parse(raw: string | null): Favorite[] {
  try {
    const saved: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.flatMap((item) =>
      item && typeof item.url === "string" && web(item.url) && typeof item.title === "string"
        ? [
            {
              url: item.url,
              title: item.title,
              ...(typeof item.favicon === "string" ? { favicon: item.favicon } : {}),
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

function readFavorites(): Favorite[] {
  const key = favoritesKey();
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {}
  if (cache?.key !== key || cache.raw !== raw) cache = { key, raw, value: parse(raw) };
  return cache.value;
}

function writeFavorites(next: Favorite[]) {
  try {
    localStorage.setItem(favoritesKey(), JSON.stringify(next));
  } catch {}
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  const stopMachines = subscribeMachines(listener);
  return () => {
    stopMachines();
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

const none: Favorite[] = [];
export const useFavorites = () => useSyncExternalStore(subscribe, readFavorites, () => none);

/** Only favicons the client may load without a broader content policy: https or small data URLs. */
const safeFavicon = (value?: string | null) =>
  value &&
  (value.startsWith("https://") || (value.startsWith("data:image/") && value.length < 16_384))
    ? value
    : undefined;

function saveFavorite(page: Favorite, title: string) {
  const current = readFavorites();
  const existing = current.find((item) => item.url === page.url);
  const favicon = safeFavicon(page.favicon) ?? existing?.favicon;
  const entry: Favorite = {
    url: page.url,
    title: title.trim() || page.title.trim() || hostLabel(page.url),
    ...(favicon ? { favicon } : {}),
  };
  writeFavorites(
    existing ? current.map((item) => (item.url === page.url ? entry : item)) : [...current, entry],
  );
}

function removeFavorite(url: string) {
  writeFavorites(readFavorites().filter((item) => item.url !== url));
}

function hostLabel(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Star in the address bar. Opens a small editor to name, rename, or remove the favorite. */
export function FavoriteButton({ page }: { page: Favorite }) {
  const favorites = useFavorites();
  const saved = favorites.find((item) => item.url === page.url);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const id = useId();
  if (!web(page.url)) return null;
  const label = saved ? "Edit favorite" : "Add to favorites";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The editor is portaled but still inside the address form's React tree.
    event.stopPropagation();
    saveFavorite(page, name);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setName(saved?.title ?? (page.title.trim() || hostLabel(page.url)));
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <InputGroupButton size="icon-xs" aria-label={label} title={label}>
          <StarIcon className={saved ? "fill-current text-primary" : undefined} />
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-72"
        aria-labelledby={`${id}-title`}
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input = document.getElementById(id) as HTMLInputElement | null;
          input?.focus();
          input?.select();
        }}
      >
        <form onSubmit={submit} className="flex flex-col gap-3">
          <PopoverTitle id={`${id}-title`}>{saved ? "Edit favorite" : "Add favorite"}</PopoverTitle>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id} className="text-ui-xs text-muted-foreground">
              Name
            </Label>
            <Input
              id={id}
              value={name}
              onChange={(event) => setName(event.target.value)}
              spellCheck={false}
              className="h-8"
            />
            <p className="truncate text-ui-xs text-muted-foreground" title={page.url}>
              {page.url.replace(/^https?:\/\//i, "")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {saved && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-1 text-muted-foreground"
                onClick={() => {
                  removeFavorite(page.url);
                  setOpen(false);
                }}
              >
                Remove
              </Button>
            )}
            <div className="ml-auto flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                {saved ? "Save" : "Add"}
              </Button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function FavoriteGlyph({ favorite }: { favorite: Favorite }) {
  const [broken, setBroken] = useState(false);
  if (favorite.favicon && !broken)
    return (
      <img
        src={favorite.favicon}
        alt=""
        className="size-5"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  return (
    <span aria-hidden="true" className="text-sm font-medium uppercase">
      {(favorite.title.trim() || hostLabel(favorite.url)).charAt(0)}
    </span>
  );
}

export function FavoritesGrid({
  favorites,
  onOpen,
}: {
  favorites: Favorite[];
  onOpen: (url: string) => void;
}) {
  return (
    <section aria-label="Favorites" className="flex flex-col gap-2">
      <h3 className="text-ui-xs font-medium text-muted-foreground">Favorites</h3>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-2">
        {favorites.map((favorite) => (
          <li key={favorite.url} className="group/favorite relative">
            <button
              type="button"
              title={`${favorite.title}\n${favorite.url}`}
              className="focus-ring flex min-h-14 w-full min-w-0 items-center gap-2 rounded-xl border border-border/65 bg-card px-2.5 py-2 pr-6 text-left hover:bg-accent/55"
              onClick={() => onOpen(favorite.url)}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground group-hover/favorite:text-foreground">
                <FavoriteGlyph favorite={favorite} />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="line-clamp-2 text-ui leading-tight font-medium wrap-anywhere">
                  {favorite.title}
                </span>
                <span className="truncate text-ui-xs text-muted-foreground">
                  {hostLabel(favorite.url)}
                </span>
              </span>
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${favorite.title} from favorites`}
              title="Remove"
              className="absolute top-1/2 right-1 size-5 -translate-y-1/2 text-muted-foreground opacity-0 group-focus-within/favorite:opacity-100 group-hover/favorite:opacity-100 hover:text-foreground focus-visible:opacity-100 [&_svg]:size-3"
              onClick={() => removeFavorite(favorite.url)}
            >
              <XIcon />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
