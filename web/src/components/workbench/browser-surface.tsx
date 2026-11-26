import { Spinner } from "@/components/ui/spinner";
import { ProjectFavicon } from "@/components/agent-task";
import { useBrowserAgent } from "./browser-agent";
import { Companion } from "@/components/companion";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MousePointer2Icon,
  ExternalLinkIcon,
  GlobeIcon,
  LockIcon,
  SearchIcon,
  ArrowUpRightIcon,
  MoreHorizontalIcon,
  RotateCwIcon,
  SquareIcon,
} from "@/components/icons";
import { apiFetch, machineEpoch, machineStorageKey, subscribeMachines } from "@/lib/machines";
import type { LivePage } from "../../../../src/shared/live-page";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { surfaces, type BrowserSurface, type Surface } from "@/lib/workbench";
import {
  canCapture,
  canOpenExternal,
  desktopBridge,
  hasCapability,
  type BridgeCapability,
  type DesktopBridge,
  type DesktopSnapshot,
  type PreviewCommand,
  type PreviewTab,
} from "@/lib/workbench-bridge";
import { clearDesktopError, useDesktop, useDesktopTab, type DesktopRun } from "@/state/desktop-store";
import { usePreviewBounds } from "@/hooks/use-desktop-preview";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@/components/ui/input-group";
import { resolveBrowserAddress } from "../../../../desktop/browser-address";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SurfaceState } from "./surface-state";
import { FavoriteButton, FavoritesGrid, useFavorites, type Favorite } from "./browser-favorites";
import { BrowserToolbarContext, useSurfaceActive } from "./surface-active";
import { pendingBrowser, savePendingBrowser, createPendingBrowser } from "./browser-opening";
import { useSharedBrowserState, useSharedBrowsers } from "./shared-browser-context";
import { SharedBrowserView } from "./shared-browser-surface";
import { DeviceToolbar } from "./device-toolbar";
import { BrowserScreenshotMenu } from "./browser-screenshot-menu";
import {
  useWorkbenchShortcut,
  workbenchShortcutAria,
  workbenchShortcutLabel,
} from "@/hooks/use-workbench-shortcut";
import { ViewportResizeHandles } from "./viewport-resize-handles";
import { fitViewport, MAX_VIEWPORT, MAX_VIEWPORT_AREA } from "../../../../desktop/browser-viewport";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

const hostOf = (value: string) => {
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
};
export function Address({
  loading = false,
  initial,
  onOpen,
  onEdit,
  large = false,
  favorite,
  startPage = false,
  readOnly = false,
}: {
  loading?: boolean;
  initial: string;
  onOpen: (url: string) => void;
  onEdit?: (text: string) => void;
  large?: boolean;
  /** The open page, which the star in the address bar adds to or edits in favorites. */
  favorite?: Favorite;
  startPage?: boolean;
  readOnly?: boolean;
}) {
  const [text, setText] = useState(initial === "about:blank" ? "" : initial);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = useSurfaceActive();
  const { show } = useContext(BrowserToolbarContext);
  useEffect(() => {
    if (!active || startPage) return;
    const focusAddress = () => {
      show();
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.select();
      });
    };
    const stop = desktopBridge()?.subscribeBrowserFocus?.(focusAddress);
    const focus = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        focusAddress();
      }
    };
    document.addEventListener("keydown", focus);
    if (large) input.current?.focus();
    return () => {
      stop?.();
      document.removeEventListener("keydown", focus);
    };
  }, [active, large, startPage, show]);
  useEffect(() => {
    if (document.activeElement !== input.current) setText(initial === "about:blank" ? "" : initial);
  }, [initial]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (readOnly) return;
    try {
      const url = resolveBrowserAddress(text);
      setError(null);
      setText(url);
      onOpen(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Enter a valid address.");
    }
  };
  const label = startPage ? "Search the web or enter an address" : "Search or enter address";
  return (
    <form
      role={startPage ? "search" : undefined}
      onSubmit={submit}
      className="flex min-w-0 flex-1 flex-col"
    >
      <InputGroup
        className={
          startPage
            ? "tot-start-page-search h-12 min-w-0 rounded-2xl border-border bg-card shadow-xs has-disabled:bg-card has-disabled:opacity-100 dark:bg-card dark:has-disabled:bg-card"
            : "h-8 min-w-0"
        }
      >
        <InputGroupAddon className={startPage ? "pl-4" : undefined}>
          {loading ? <Spinner aria-label="Loading page" /> : <SearchIcon />}
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          aria-label={label}
          aria-invalid={Boolean(error)}
          value={text}
          readOnly={readOnly}
          placeholder={label}
          spellCheck={false}
          autoCapitalize="off"
          inputMode={startPage ? "search" : "url"}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setText(event.target.value);
            onEdit?.(event.target.value);
          }}
          className="min-w-0"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setText(initial === "about:blank" ? "" : initial);
              setError(null);
              input.current?.blur();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          {favorite && <FavoriteButton key={favorite.url} page={favorite} />}
          <InputGroupButton
            type="submit"
            size={startPage ? "icon-sm" : "icon-xs"}
            aria-label="Go"
            disabled={readOnly || !text.trim()}
          >
            <ArrowUpRightIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {error && (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
function screenshotFile(dataUrl: string, url: string) {
  const raw = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  return new File(
    [Uint8Array.from(raw, (character) => character.charCodeAt(0))],
    `preview-${hostOf(url).replace(/[^a-z0-9.-]/gi, "-") || "page"}-${Date.now()}.png`,
    { type: "image/png" },
  );
}
const recentKey = () => machineStorageKey("tot:preview-recent:v1");
function readRecent(projectId: string | null): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey()) ?? "{}");
    return [
      ...new Set<string>(
        projectId
          ? (saved[projectId] ?? [])
          : (saved.__all__ ?? (Object.values(saved).filter(Array.isArray).flat() as string[])),
      ),
    ]
      .filter((url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url))
      .slice(0, 8);
  } catch {
    return [];
  }
}
function remember(projectId: string | null, url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey()) ?? "{}");
    saved.__all__ = [url, ...readRecent(null).filter((item) => item !== url)].slice(0, 8);
    saved[projectId ?? "__none__"] = [
      url,
      ...readRecent(projectId).filter((item) => item !== url),
    ].slice(0, 8);
    localStorage.setItem(recentKey(), JSON.stringify(saved));
  } catch {}
}
type Server = {
  url: string;
  port: number;
  title: string;
  verified: "html";
  access: "service-host-loopback";
};
type ProjectPreviews = {
  protocol: "tot-project-previews-v1";
  instanceId: string;
  environmentId: string;
  projectId: string;
  scopeKey: string;
  locality: "service-host";
  servers: Server[];
  observedAt?: string;
  expiresAt?: number;
  incomplete: boolean;
  notice?: string;
  unavailable?: string;
};
type Discovery =
  | { kind: "loading" }
  | { kind: "ready"; data: ProjectPreviews }
  | { kind: "error"; message: string };
const preferenceKey = () => machineStorageKey("tot:preview-choice:v1");
function preferred(scope: string): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey()) ?? "{}");
    return typeof saved[scope] === "string" ? saved[scope] : null;
  } catch {
    return null;
  }
}
function choose(scope: string, url: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey()) ?? "{}");
    delete saved[scope];
    localStorage.setItem(
      preferenceKey(),
      JSON.stringify(Object.fromEntries([...Object.entries(saved), [scope, url]].slice(-32))),
    );
  } catch {}
}
function DiscoveryNotes({
  discovery,
  canOpenLocal,
  onRetry,
}: {
  discovery: Discovery | null;
  canOpenLocal: boolean;
  onRetry: () => void;
}) {
  const data = discovery?.kind === "ready" ? discovery.data : null;
  return (
    <>
      {discovery?.kind === "loading" && (
        <SurfaceState kind="loading" label="Looking for running project pages…" />
      )}
      {discovery?.kind === "error" && (
        <SurfaceState kind="error" message={discovery.message} onRetry={onRetry} />
      )}
      {data?.unavailable && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {data.unavailable}
        </p>
      )}
      {data && !data.unavailable && data.servers.length === 0 && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          No running pages found for this project. Enter an address above or check again.
        </p>
      )}
      {data?.notice && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {data.notice}
        </p>
      )}
      {data && !canOpenLocal && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          These pages run on the computer hosting Tot. Open Tot on that computer to view them here,
          or enter an address this computer can reach.
        </p>
      )}
    </>
  );
}
function RunningPages({
  servers,
  canOpenLocal,
  onOpen,
}: {
  servers: Server[];
  canOpenLocal: boolean;
  onOpen: (url: string, explicitServer?: boolean) => void;
}) {
  if (!servers.length) return null;
  return (
    <Command className="h-auto min-h-0 rounded-lg border">
      <CommandInput placeholder="Choose a running page…" />
      <CommandList className="max-h-60 overscroll-contain">
        <CommandEmpty>No matching pages.</CommandEmpty>
        <CommandGroup heading="Project pages">
          {servers.map((server) => (
            <CommandItem
              key={server.url}
              value={server.url}
              disabled={!canOpenLocal}
              onSelect={() => onOpen(server.url, true)}
              className="items-start whitespace-normal"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <span>{server.title}</span>
                <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {server.url}
                </span>
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
function pageLabel(url: string) {
  try {
    const parsed = new URL(url);
    const rest = `${parsed.pathname}${parsed.search}`;
    return { host: parsed.host, rest: rest === "/" ? "" : rest };
  } catch {
    return { host: url, rest: "" };
  }
}
/** The new-tab page shows only the latest few pages; the stored history stays intact. */
const RECENT_SHOWN = 3;
let livePageCache: { host: number; pages: LivePage[]; expires: number } | undefined;

function LivePages({ onOpen }: { onOpen: (url: string) => void }) {
  const active = useSurfaceActive();
  const host = useSyncExternalStore(subscribeMachines, machineEpoch);
  const terminals = useStoreSelector((state) => state.terminals);
  const projects = useDiscoveryProjects();
  const cached = livePageCache?.host === host && livePageCache.expires > Date.now() ? livePageCache : undefined;
  const [result, setResult] = useState(cached);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let refresh: ReturnType<typeof setTimeout>;
    const publish = (pages: LivePage[]) => {
      if (controller.signal.aborted) return;
      livePageCache = { host, pages, expires: Date.now() + 15_000 };
      setResult(livePageCache);
    };
    const load = async () => {
      try {
        if (document.visibilityState !== "visible") return;
        const response = await apiFetch("/api/workbench/live-pages", { signal: controller.signal });
        const pages: LivePage[] = response.ok ? await response.json() : [];
        publish(pages);
      } catch {
        publish([]);
      } finally {
        if (!controller.signal.aborted) refresh = setTimeout(() => void load(), 6_000);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(refresh);
    };
  }, [active, host, terminals]);
  const pages = cached?.pages ?? (result?.host === host && result.expires > Date.now() ? result.pages : []);
  if (!pages.length) return null;
  return (
    <section aria-label="Live pages" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-ui-xs font-medium text-foreground/85">Live pages</h3>
      <ul className="grid min-w-0 grid-cols-1 gap-0.5 rounded-xl bg-muted/65 p-2">
        {pages.map(({ name, url, projectId }) => {
          const project = projects.find((entry) => entry.id === projectId);
          return (
            <li key={url} className="min-w-0">
              <button
                type="button"
                title={url}
                aria-description={project?.title}
                className="focus-ring flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent/70"
                onClick={() => onOpen(url)}
              >
                <span aria-hidden="true" className="relative grid size-4 shrink-0 place-items-center">
                  {project ? (
                    <ProjectFavicon project={project} className="size-4" />
                  ) : (
                    <GlobeIcon className="size-3.5 text-muted-foreground" />
                  )}
                  <span className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-green-500 ring-1 ring-background" />
                </span>
                <span className="min-w-0 max-w-[62%] truncate text-ui font-medium">{name}</span>
                <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
                  {url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                </span>
                <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RecentPages({ recent, onOpen }: { recent: string[]; onOpen: (url: string) => void }) {
  if (!recent.length) return null;
  return (
    <section aria-label="Recent pages" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-ui-xs font-medium text-muted-foreground">Recent pages</h3>
      <ul className="grid grid-cols-1 gap-0.5 rounded-xl bg-muted/35 p-2">
        {recent.map((url) => {
          const { host, rest } = pageLabel(url);
          return (
            <li key={url}>
              <button
                type="button"
                title={url}
                className="focus-ring flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent/70"
                onClick={() => onOpen(url)}
              >
                <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 max-w-[70%] shrink-0 truncate text-ui">{host}</span>
                {rest && (
                  <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
                    {rest}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type ChromeNavigation = {
  canGoBack?: boolean;
  canGoForward?: boolean;
  loading?: boolean;
  reloadDisabled?: boolean;
  reloadTitle?: string;
  onBack?: () => void;
  onForward?: () => void;
  onReload?: () => void;
};

/** Navigation and address row that stays at the top of every browser tab state. */
function BrowserChrome({
  navigation = {},
  children,
}: {
  navigation?: ChromeNavigation;
  children: ReactNode;
}) {
  const { canGoBack, canGoForward, loading, onBack, onForward, onReload } = navigation;
  return (
    <div
      role="toolbar"
      aria-label="Browser controls"
      className="flex min-h-11 shrink-0 items-center gap-1 px-2 py-1.5 [&_svg]:size-4"
    >
      <div role="group" aria-label="Navigation" className="flex items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={!canGoBack || !onBack}
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={!canGoForward || !onForward}
          onClick={onForward}
        >
          <ArrowRightIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={loading ? "Stop loading" : "Reload page"}
          disabled={!onReload || navigation.reloadDisabled}
          title={navigation.reloadTitle}
          onClick={onReload}
        >
          {loading ? <SquareIcon /> : <RotateCwIcon />}
        </Button>
      </div>
      {children}
    </div>
  );
}

/** Quiet content below the chrome while a tab shows no website. */
function BlankPage({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-md flex-col gap-6 px-5 pt-[min(14vh,7rem)] pb-10">
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="mb-1 flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
            <GlobeIcon />
          </span>
          <h2 className="text-sm font-medium">{title}</h2>
          {description && (
            <p className="text-ui-xs text-pretty text-muted-foreground">{description}</p>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

function NewTabPage({
  onOpen,
  description,
  children,
  loading,
  initial = "",
  onEdit,
}: {
  onOpen: (url: string) => void;
  description?: ReactNode;
  children?: ReactNode;
  loading?: boolean;
  initial?: string;
  onEdit?: (text: string) => void;
}) {
  const favorites = useFavorites();
  const [history] = useState(() => readRecent(null));
  const recent = history
    .filter((url) => !favorites.some((favorite) => favorite.url === url))
    .slice(0, RECENT_SHOWN);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-[38rem] flex-col gap-7 px-5 pt-[clamp(2rem,13dvh,7rem)] pb-9 sm:px-7">
        <div className="mx-auto flex w-full max-w-[30rem] flex-col items-center gap-5 pb-2">
          <Companion className="size-16" />
          <div className="w-full">
            <Address
              startPage
              initial={initial}
              loading={loading}
              onEdit={onEdit}
              onOpen={onOpen}
            />
          </div>
        </div>
        {favorites.length > 0 && <FavoritesGrid favorites={favorites} onOpen={onOpen} />}
        <LivePages onOpen={onOpen} />
        <RecentPages recent={recent} onOpen={onOpen} />
        {children}
        {description && (
          <p className="text-center text-ui-xs text-pretty text-muted-foreground">{description}</p>
        )}
      </div>
    </div>
  );
}

function ProjectPages({
  discovery,
  onRetry,
  onOpen,
  canOpenLocal,
  locked,
}: {
  discovery: Discovery | null;
  onRetry: () => void;
  onOpen: (url: string, explicitServer?: boolean) => void;
  canOpenLocal: boolean;
  locked: boolean;
}) {
  return (
    <details className="rounded-lg border border-border/70">
      <summary className="focus-ring cursor-pointer rounded-lg px-3 py-2 text-ui-xs font-medium text-muted-foreground hover:text-foreground">
        Project pages
      </summary>
      <div className="flex flex-col gap-3 px-3 pb-3">
        <DiscoveryNotes discovery={discovery} canOpenLocal={canOpenLocal} onRetry={onRetry} />
        <RunningPages
          servers={discovery?.kind === "ready" ? discovery.data.servers : []}
          canOpenLocal={canOpenLocal}
          onOpen={onOpen}
        />
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={onRetry}
          disabled={discovery?.kind === "loading" || locked}
        >
          Check again
        </Button>
      </div>
    </details>
  );
}

const unadvertised = "Not available in this version of Tot.";

export function BrowserMenu({
  tab,
  web,
  unavailable,
  command,
  onToggleDeviceToolbar,
  onToggleVideoPictureInPicture,
}: {
  tab: PreviewTab;
  web: boolean;
  unavailable: (capability: BridgeCapability) => boolean;
  command: (input: PreviewCommand) => void;
  onToggleDeviceToolbar?: () => void;
  onToggleVideoPictureInPicture?: (mode?: "feed" | "page") => void;
}) {
  const locked = tab.controlledBy === "tot";
  const control = (capability: BridgeCapability, allowLocked = false) => ({
    disabled: unavailable(capability) || (locked && !allowLocked),
    title: unavailable(capability) ? unadvertised : locked && !allowLocked ? "Take over to use this control" : undefined,
  });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="More browser controls"
          data-tot-browser-menu-trigger
          className="aria-expanded:focus-visible:border-transparent aria-expanded:focus-visible:ring-0"
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="tot-browser-menu max-h-72 min-w-52 outline-hidden">
        <DropdownMenuGroup>
          {!unavailable("browserPasswords") && !locked && /^https:/i.test(tab.url) && (
            <DropdownMenuItem onSelect={() => command({ type: "passwords", tabId: tab.id })}>
              {tab.privateLogin ? "Saved passwords…" : "Sign in privately…"}
            </DropdownMenuItem>
          )}
          {web && tab.adBlocking !== undefined && (
            <DropdownMenuCheckboxItem
              checked={tab.adBlocking}
              onCheckedChange={() => command({ type: "adBlocking", tabId: tab.id })}
            >
              Block ads and trackers on this site
            </DropdownMenuCheckboxItem>
          )}
          {onToggleVideoPictureInPicture && web && (!tab.privateLogin || tab.floatingPage) && (
            <DropdownMenuItem onSelect={() => onToggleVideoPictureInPicture()}>
              {tab.floatingPage
                ? "Return page to tab"
                : tab.videoPictureInPicture
                  ? "Return video to tab"
                  : "Picture-in-picture"}
            </DropdownMenuItem>
          )}
          {onToggleVideoPictureInPicture &&
            web &&
            !tab.floatingPage &&
            !tab.floatingVideo &&
            !unavailable("floatingPage") && (
              <DropdownMenuItem onSelect={() => onToggleVideoPictureInPicture("page")}>
                Float page
              </DropdownMenuItem>
            )}
          {onToggleVideoPictureInPicture &&
            web &&
            !tab.floatingPage &&
            !tab.videoPictureInPicture &&
            !tab.privateLogin &&
            !unavailable("floatingVideo") && (
              <DropdownMenuItem onSelect={() => onToggleVideoPictureInPicture("feed")}>
                Float video feed
              </DropdownMenuItem>
            )}
          <DropdownMenuItem
            {...control("deviceToolbar")}
            disabled={control("deviceToolbar").disabled || !onToggleDeviceToolbar}
            onSelect={onToggleDeviceToolbar}
          >
            {tab.viewport ? "Hide device toolbar" : "Show device toolbar"}
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            {...control("hardReload")}
            onSelect={() => command({ type: "hardReload", tabId: tab.id })}
          >
            Hard reload
          </DropdownMenuItem>
          <DropdownMenuItem
            {...control("devtools", true)}
            onSelect={() => command({ type: "devtools", tabId: tab.id })}
          >
            Developer tools
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger {...control("zoom")}>
              Zoom ({Math.round((tab.zoomFactor ?? 1) * 100)}%)
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="tot-browser-menu outline-hidden">
                <DropdownMenuGroup>
                  {([["in", "Zoom in"], ["out", "Zoom out"], ["reset", "Reset zoom"]] as const)
                    .map(([value, label]) => (
                      <DropdownMenuItem key={value} onSelect={() => command({ type: "zoom", tabId: tab.id, value })}>
                        {label}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger {...control("colorScheme")}>Appearance</DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="tot-browser-menu outline-hidden">
                <DropdownMenuRadioGroup value={tab.colorScheme ?? "system"}>
                  {(["system", "light", "dark"] as const).map((value) => (
                    <DropdownMenuRadioItem
                      key={value}
                      value={value}
                      onSelect={() => command({ type: "colorScheme", tabId: tab.id, value })}
                    >
                      {value[0].toUpperCase() + value.slice(1)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger {...control("clearData")} disabled={control("clearData").disabled || !web}>
              Site data
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="tot-browser-menu outline-hidden">
                <DropdownMenuGroup>
                  {(["cookies", "cache"] as const).map((data) => (
                    <DropdownMenuItem key={data} onSelect={() => command({ type: "clearData", tabId: tab.id, data })}>
                      Clear site {data}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BrowserToolbar({
  tab,
  snapshot,
  run,
  command,
  onOpen,
  onCapture,
  onToggleDeviceToolbar,
  onVideoMessage,
}: {
  tab: PreviewTab;
  snapshot: DesktopSnapshot | null;
  run: DesktopRun;
  command: (input: PreviewCommand) => void;
  onOpen: (url: string) => void;
  onCapture: (file: File) => void;
  onToggleDeviceToolbar: () => void;
  onVideoMessage: (message: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const cancelPicking = () =>
    run(async (api) => {
      await api.cancelPreviewAnnotation?.({ tabId: tab.id });
    });
  const cancelFromEffect = useEffectEvent(() => cancelPicking());
  useEffect(() => {
    if (!picking) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      void cancelFromEffect();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [picking, run, tab.id]);
  const unavailable = (capability: BridgeCapability) => !hasCapability(snapshot, capability);
  const web = /^https?:\/\//i.test(tab.url);
  const stopUnavailable = tab.loading && unavailable("stop");
  const locked = tab.controlledBy === "tot";
  const canAnnotate = web && !tab.privateLogin && !tab.floatingPage && !unavailable("annotate");
  const active = useSurfaceActive();
  const toggleAnnotation = () => {
    if (picking) {
      void cancelPicking();
      return;
    }
    setPicking(true);
    void run(async (api) => {
      if (!api.pickPreview) return;
      const style = getComputedStyle(document.documentElement);
      const color = (name: string, fallback: string) =>
        style.getPropertyValue(name).trim() || fallback;
      await api.pickPreview({
        tabId: tab.id,
        theme: {
          colorScheme: style.colorScheme.includes("dark") ? "dark" : "light",
          radius: "8px",
          background: color("--background", "#202126"),
          foreground: color("--foreground", "#eeeeee"),
          popover: color("--popover", "#26272b"),
          popoverForeground: color("--popover-foreground", "#eeeeee"),
          primary: color("--primary", "#6d83f2"),
          primaryForeground: color("--primary-foreground", "#ffffff"),
          muted: color("--muted", "#303136"),
          mutedForeground: color("--muted-foreground", "#a0a0a8"),
          accent: color("--accent", "#383a41"),
          accentForeground: color("--accent-foreground", "#eeeeee"),
          border: color("--border", "#45464d"),
          input: color("--input", "#45464d"),
          ring: color("--ring", "#6d83f2"),
          fontSans: "system-ui, sans-serif",
          fontMono: "ui-monospace, monospace",
        },
      });
    }).finally(() => setPicking(false));
  };
  useWorkbenchShortcut("toggle-browser-annotation", active && canAnnotate, toggleAnnotation);
  const toggleVideo = (mode?: "feed" | "page") =>
    void run(async (api) => {
      const result = await api.toggleVideoPictureInPicture?.({
        tabId: tab.id,
        ...(mode === "feed" ? { feed: true } : mode === "page" ? { page: true } : {}),
      });
      onVideoMessage(
        result === "unavailable"
          ? "Play a video to float the feed."
          : result === "blocked"
            ? "This page couldn’t open in picture-in-picture."
            : "",
      );
    }, tab.id);
  return (
    <BrowserChrome
      navigation={{
        canGoBack: tab.canGoBack && !locked,
        canGoForward: tab.canGoForward && !locked,
        loading: tab.loading,
        reloadDisabled: locked || stopUnavailable,
        reloadTitle: locked ? "Take over to reload this page" : stopUnavailable ? unadvertised : undefined,
        onBack: () => command({ type: "back", tabId: tab.id }),
        onForward: () => command({ type: "forward", tabId: tab.id }),
        onReload: () => command({ type: tab.loading ? "stop" : "reload", tabId: tab.id }),
      }}
    >
      <Address
        loading={tab.loading}
        initial={tab.url}
        onOpen={onOpen}
        readOnly={locked}
        favorite={{ url: tab.url, title: tab.title, favicon: tab.favicon ?? undefined }}
      />
      {!unavailable("browserPasswords") &&
        !locked &&
        /^https:/i.test(tab.url) &&
        (tab.passwordField || tab.privateLogin) && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tab.privateLogin ? "Saved passwords" : "Sign in privately"}
            title={tab.privateLogin ? "Saved passwords" : "Sign in privately"}
            onClick={() => command({ type: "passwords", tabId: tab.id })}
          >
            <LockIcon />
          </Button>
        )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Annotate elements, regions, and drawings"
        title={`${picking ? "Exit annotation mode" : "Annotate elements, regions, and drawings"} (${workbenchShortcutLabel("toggle-browser-annotation")})`}
        aria-keyshortcuts={workbenchShortcutAria("toggle-browser-annotation")}
        aria-pressed={picking}
        disabled={!canAnnotate}
        className={picking ? "bg-accent text-accent-foreground" : undefined}
        onClick={toggleAnnotation}
      >
        <MousePointer2Icon />
      </Button>
      <BrowserScreenshotMenu
        disabled={!canCapture(snapshot) || !web || tab.privateLogin}
        capture={async () => {
          const api = desktopBridge();
          if (!api) throw new Error("The desktop browser is unavailable.");
          const shot = await api.capturePreview({ tabId: tab.id });
          return screenshotFile(shot.dataUrl, shot.url);
        }}
        onAttach={onCapture}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Open externally"
        title={canOpenExternal(snapshot) ? "Open externally" : unadvertised}
        disabled={!canOpenExternal(snapshot) || !web}
        onClick={() => void run((api) => api.openExternal({ url: tab.url }))}
      >
        <ExternalLinkIcon />
      </Button>
      <BrowserMenu
        tab={tab}
        web={web}
        unavailable={unavailable}
        command={command}
        onToggleDeviceToolbar={onToggleDeviceToolbar}
        onToggleVideoPictureInPicture={
          unavailable("videoPictureInPicture") || tab.controlledBy === "tot"
            ? undefined
            : toggleVideo
        }
      />
    </BrowserChrome>
  );
}

/** Running project pages for a pending tab's project, verified against this Tot connection. */
function usePreviewDiscovery(
  enabled: boolean,
  project: string | null,
  identity: string,
  refresh: number,
) {
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  // eslint-disable-next-line react-doctor/no-set-state-after-await-in-effect -- every setter is gated by this effect's abort signal, which its cleanup aborts
  useEffect(() => {
    if (!enabled || !project || !identity.split(":").every(Boolean)) return;
    const controller = new AbortController();
    setDiscovery({ kind: "loading" });
    void apiFetch(`/api/workbench/servers?projectId=${encodeURIComponent(project)}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Preview discovery failed.");
        if (
          data.protocol !== "tot-project-previews-v1" ||
          data.projectId !== project ||
          `${data.instanceId}:${data.environmentId}` !== identity ||
          !Array.isArray(data.servers)
        )
          throw new Error(
            "Preview discovery belongs to a different project or connection. Refresh the connection.",
          );
        if (!controller.signal.aborted) setDiscovery({ kind: "ready", data });
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setDiscovery({
            kind: "error",
            message: reason instanceof Error ? reason.message : "Preview discovery failed.",
          });
      });
    return () => controller.abort();
  }, [enabled, project, identity, refresh]);
  return [discovery, setDiscovery] as const;
}

/** A pending tab's discovery is usable only while it is fresh and belongs to this connection. */
function freshDiscovery(discovery: Discovery | null, project: string | null, identity: string) {
  if (discovery?.kind !== "ready") return null;
  const data = discovery.data;
  return data.projectId === project &&
    `${data.instanceId}:${data.environmentId}` === identity &&
    data.expiresAt &&
    data.expiresAt >= Date.now()
    ? data
    : null;
}

function PendingBrowser({
  surface,
  bridge,
  snapshot,
  error,
  run,
  onRebind,
}: {
  surface: BrowserSurface;
  bridge: DesktopBridge;
  snapshot: DesktopSnapshot | null;
  error: string | null;
  run: DesktopRun;
  onRebind: (surface: Surface) => void;
}) {
  const active = useSurfaceActive();
  const identity = useStoreSelector(
    (state) => `${state.meta?.instanceId ?? ""}:${state.meta?.connection?.environmentId ?? ""}`,
  );
  const key = `${identity}:${surface.tabId}`;
  const session = pendingBrowser(key, surface.id, surface.projectId);
  const project = session.projectId;
  const [refresh, setRefresh] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const live = useRef({ key, active, mounted: true });
  useLayoutEffect(() => {
    live.current = { key, active, mounted: true };
    return () => {
      live.current.mounted = false;
    };
  }, [key, active]);
  const localHost = snapshot?.previewHost;
  const canOpenLocal = Boolean(
    localHost?.locality === "service-host" &&
    `${localHost.instanceId}:${localHost.environmentId}` === identity &&
    hasCapability(snapshot, "idempotentCreate"),
  );
  const [discovery] = usePreviewDiscovery(
    Boolean(surface.pending && active),
    project,
    identity,
    refresh,
  );
  const command = (input: PreviewCommand) => void run((api) => api.command(input));
  const open = (url: string, automatic = false) => {
    if (session.cancelled || session.navigation) return;
    if (!automatic) {
      session.manual = true;
      session.intent = url;
      savePendingBrowser(key, session);
    }
    if (automatic && (session.manual || !live.current.active)) return;
    if (automatic) session.intent = url;
    setOpenError(null);
    setOpening(true);
    void createPendingBrowser(key, session, bridge, snapshot, identity)
      .then((tabId) => {
        if (live.current.key !== key) {
          session.cancelled = true;
          command({ type: "close", tabId });
          return;
        }
        if (session.cancelled || session.navigation || !live.current.mounted) return;
        if (automatic && (session.manual || !live.current.active)) return;
        const address = automatic ? url : session.intent;
        if (!address) return;
        session.navigation = address;
        session.bound = true;
        savePendingBrowser(key, session);
        command({ type: "navigate", tabId, url: address });
        onRebind(surfaces.browser(tabId, false, session.projectId));
      })
      .catch((reason) => {
        if (live.current.mounted && live.current.key === key)
          setOpenError(reason instanceof Error ? reason.message : "Could not open the browser.");
      })
      .finally(() => {
        if (live.current.mounted && live.current.key === key) setOpening(false);
      });
  };
  // A pending tab binds to its created native tab once the desktop reports it, or opens the
  // single verified (or previously chosen) project page.
  const settlePending = useEffectEvent(() => {
    if (!surface.pending || !active || session.cancelled) return;
    const createdId = session.creation?.kind === "created" ? session.creation.tabId : null;
    if (
      session.navigation &&
      createdId &&
      snapshot?.tabs.some((item) => item.id === createdId && item.creationKey === key)
    ) {
      session.bound = true;
      onRebind(surfaces.browser(createdId, false, session.projectId));
      return;
    }
    const data =
      canOpenLocal && !session.manual ? freshDiscovery(discovery, project, identity) : null;
    if (!data || data.incomplete) return;
    const previous = preferred(data.scopeKey);
    const chosen =
      data.servers.find((server) => server.url === previous) ??
      (data.servers.length === 1 ? data.servers[0] : null);
    if (chosen?.verified === "html" && chosen.access === "service-host-loopback")
      open(chosen.url, true);
  });
  // The desktop shell creates the tab outside React, so the surface learns its id from the snapshot.
  useEffect(() => {
    // eslint-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent -- binds a persisted pending surface to the native tab the desktop shell reports
    settlePending();
  }, [discovery, active, canOpenLocal, project, identity, session, snapshot, surface.pending]);
  const manualOpen = (url: string, explicitServer = false) => {
    session.manual = true;
    savePendingBrowser(key, session);
    if (explicitServer) {
      if (!canOpenLocal || discovery?.kind !== "ready") return;
      const data = discovery.data;
      if (!data.expiresAt || data.expiresAt < Date.now()) {
        setOpenError("This list is out of date. Check again before opening this page.");
        setRefresh((value) => value + 1);
        return;
      }
      if (
        data.projectId !== project ||
        `${data.instanceId}:${data.environmentId}` !== identity ||
        !data.servers.some(
          (server) =>
            server.url === url &&
            server.verified === "html" &&
            server.access === "service-host-loopback",
        )
      )
        return;
      choose(data.scopeKey, url);
    }
    open(url);
  };
  const failure = openError || error;
  const retryAddress =
    openError && !session.cancelled && !session.creation ? session.intent : null;
  const retry = () => {
    setOpenError(null);
    setRefresh((value) => value + 1);
  };
  const editAddress = (text: string) => {
    session.manual = true;
    session.address = text;
    savePendingBrowser(key, session);
  };
  return (
    <section className="flex h-full min-h-0 flex-col">
      <BrowserChrome>
        <Address
          loading={opening}
          initial={session.address}
          onEdit={editAddress}
          onOpen={(url) => manualOpen(url)}
          large
        />
      </BrowserChrome>
      {failure && (
        <SurfaceState
          kind="error"
          message={failure}
          onRetry={retryAddress ? () => open(retryAddress) : undefined}
        />
      )}
      <NewTabPage
        onOpen={manualOpen}
        loading={opening}
        initial={session.address}
        onEdit={editAddress}
      >
        {project && (
          <ProjectPages
            discovery={discovery}
            onRetry={retry}
            onOpen={manualOpen}
            canOpenLocal={canOpenLocal}
            locked={Boolean(session.creation)}
          />
        )}
      </NewTabPage>
    </section>
  );
}

/** Opens an address in a fresh desktop tab and moves this surface onto it. */
function useNewDesktopTab(
  bridge: DesktopBridge,
  onRebind: (surface: Surface) => void,
  projectId: string | null = null,
) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const open = async (url: string) => {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    setError(null);
    try {
      const next = await bridge.createPreview({ url, activate: true });
      if (!next.activeTabId) throw new Error("The page did not open.");
      onRebind(surfaces.browser(next.activeTabId, false, projectId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open this page.");
    } finally {
      busy.current = false;
      setOpening(false);
    }
  };
  return { open, opening, error };
}

function ClosedBrowser({
  surface,
  bridge,
  error,
  onRebind,
}: {
  surface: BrowserSurface;
  bridge: DesktopBridge;
  error: string | null;
  onRebind: (surface: Surface) => void;
}) {
  const reopen = useNewDesktopTab(bridge, onRebind, surface.projectId);
  const failure = reopen.error || error;
  return (
    <section className="flex h-full min-h-0 flex-col">
      <BrowserChrome>
        <Address loading={reopen.opening} initial="" onOpen={(url) => void reopen.open(url)} />
      </BrowserChrome>
      {failure && <SurfaceState kind="error" message={failure} />}
      <NewTabPage onOpen={(url) => void reopen.open(url)} loading={reopen.opening} />
    </section>
  );
}

const blankUrl = (url: string) => url === "" || url === "about:blank";

/**
 * One controller at a time. While Tot drives a tab the desktop holds back the user's input and
 * closing; this bar says so and offers the ways out.
 */
export function BrowserControlBar({
  controlledBy,
  agentThreadId,
  onTakeOver,
  onHandBack,
  onOpenOwnTab,
}: {
  controlledBy: PreviewTab["controlledBy"];
  agentThreadId?: string;
  onTakeOver: () => void;
  onHandBack: () => void;
  onOpenOwnTab?: () => void;
}) {
  const owner = useBrowserAgent(agentThreadId);
  if (!controlledBy) return null;
  const tot = controlledBy === "tot";
  const worker = owner.role === "Worker";
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span>
        {tot
          ? `${worker ? "A worker" : owner.name} is using this tab. Take over to click or type here.`
          : `You are using this tab. Hand it back to ${worker ? "the worker" : owner.name} when you’re done.`}
      </span>
      <span className="flex items-center gap-1">
        {tot && onOpenOwnTab && (
          <Button variant="ghost" size="sm" onClick={onOpenOwnTab}>
            Open my own tab
          </Button>
        )}
        <Button
          variant={tot ? "secondary" : "ghost"}
          size="sm"
          onClick={tot ? onTakeOver : onHandBack}
        >
          {tot ? "Take over" : "Hand back"}
        </Button>
      </span>
    </div>
  );
}

function PageLoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <SurfaceState kind="error" message={message} onRetry={onRetry} onDismiss={() => setDismissed(true)} />
  );
}

function OpenBrowser({
  tab,
  snapshot,
  error,
  run,
  onCapture,
  onOpenOwnTab,
}: {
  tab: PreviewTab;
  snapshot: DesktopSnapshot | null;
  error: string | null;
  run: DesktopRun;
  onCapture: (file: File) => void;
  onOpenOwnTab?: () => void;
}) {
  const active = useSurfaceActive();
  const { target: toolbarTarget, overlay: toolbarOverlay, coversPage } = useContext(BrowserToolbarContext);
  const floating = Boolean(tab.floatingVideo || tab.floatingPage);
  const locked = tab.controlledBy === "tot";
  const host = useRef<HTMLDivElement>(null);
  const viewportArea = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 1280, height: 800 });
  useLayoutEffect(() => {
    const element = viewportArea.current;
    if (!element) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setAvailable((previous) =>
        previous.width === next.width && previous.height === next.height ? previous : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [floating]);
  const [dragViewport, setDragViewport] = useState<PreviewTab["viewport"]>(null);
  const [aspectLocked, setAspectLocked] = useState(false);
  const [videoMessage, setVideoMessage] = useState<{ url: string; text: string } | null>(null);
  const viewport = deriveOpenBrowserViewport(tab, dragViewport);
  const viewportSpace = {
    width: Math.max(1, available.width - 36),
    height: Math.max(1, available.height - 36),
  };
  const layout = viewport ? fitViewport(viewport, viewportSpace.width, viewportSpace.height) : null;
  // An empty tab shows Tot's new-tab page instead of the native guest's blank document.
  const blank = deriveOpenBrowserBlank(tab);
  const frozen = usePreviewBounds(host, tab.id, active && !blank && !floating, {
    layoutRoot: viewportArea,
    toolbar: toolbarOverlay,
    toolbarCoversPage: coversPage,
  });
  const runForTab: DesktopRun = (fn) => run(fn, tab.id);
  const activateSurface = useEffectEvent(() => {
    if (active && snapshot?.activeTabId !== tab.id)
      void runForTab((api) => api.command({ type: "activate", tabId: tab.id }));
  });
  // Select when the user changes surfaces, not on every automation snapshot.
  // Otherwise an agent opening another tab triggers a focus-command loop.
  useEffect(() => {
    activateSurface();
  }, [active, tab.id]);
  useEffect(() => {
    if (!tab.privateLogin && !tab.loading && !tab.error) remember(tab.projectId, tab.url);
  }, [tab.url, tab.loading, tab.error, tab.projectId, tab.privateLogin]);
  const command = (input: PreviewCommand) => void runForTab((api) => api.command(input));
  const navigate = (url: string) => command({ type: "navigate", tabId: tab.id, url });
  const changeViewport = (value: PreviewTab["viewport"]) =>
    runForTab((api) => api.command({ type: "viewport", tabId: tab.id, value: value ?? null }));
  const toggleDeviceToolbar = () => {
    const width = Math.max(240, Math.min(MAX_VIEWPORT, available.width - 16));
    const height = Math.max(
      240,
      Math.min(MAX_VIEWPORT, available.height - 54, Math.floor(MAX_VIEWPORT_AREA / width)),
    );
    void changeViewport(tab.viewport ? null : { width, height });
  };
  const toolbar = (
    <>
      <BrowserToolbar
        tab={tab}
        snapshot={snapshot}
        run={runForTab}
        command={command}
        onOpen={navigate}
        onCapture={onCapture}
        onToggleDeviceToolbar={toggleDeviceToolbar}
        onVideoMessage={(text) => setVideoMessage({ url: tab.url, text })}
      />
      {videoMessage?.url === tab.url && videoMessage.text && (
        <p role="status" className="shrink-0 px-3 py-1.5 text-xs text-muted-foreground">
          {videoMessage.text}
        </p>
      )}
      {hasCapability(snapshot, "totControl") && !floating && (
        <BrowserControlBar
          controlledBy={tab.controlledBy}
          agentThreadId={tab.agentThreadId}
          onTakeOver={() => command({ type: "takeOver", tabId: tab.id })}
          onHandBack={() => command({ type: "handBack", tabId: tab.id })}
          onOpenOwnTab={onOpenOwnTab}
        />
      )}
      {tab.viewport && (
        <DeviceToolbar
          viewport={viewport!}
          disabled={locked}
          onChange={changeViewport}
          locked={aspectLocked}
          onLockChange={setAspectLocked}
        />
      )}
    </>
  );
  return (
    <section className="flex h-full min-h-0 flex-col">
      {toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar}
      {error && <SurfaceState kind="error" message={error} onDismiss={clearDesktopError} />}
      {tab.error && (
        <PageLoadError
          key={`${tab.url}\n${tab.error}`}
          message={tab.error}
          onRetry={locked ? undefined : () => command({ type: "reload", tabId: tab.id })}
        />
      )}
      {floating ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
          <p className="text-sm text-muted-foreground">This tab is open in a floating window.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void runForTab(async (api) => {
                await api.toggleVideoPictureInPicture?.({ tabId: tab.id });
              })
            }
          >
            Return to tab
          </Button>
        </div>
      ) : (
        <div
          ref={viewportArea}
          className={`flex min-h-0 flex-1 overflow-hidden ${layout ? "items-start justify-center bg-muted/30 p-[18px]" : ""}`}
        >
          <div className={layout ? "relative shrink-0" : "flex min-h-0 flex-1"}>
            <OpenBrowserDetails sectionState={{ host, layout, blank, navigate, frozen }} />
            {layout && tab.viewport && !locked && (
              <ViewportResizeHandles
                viewport={tab.viewport}
                scale={layout.scale}
                available={viewportSpace}
                locked={aspectLocked}
                onPreview={setDragViewport}
                onChange={changeViewport}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Empty, closed or connecting shared tab; a live shared tab renders in SharedBrowserView. */
function SharedBlankTab({
  surface,
  onRebind,
}: {
  surface: BrowserSurface;
  onRebind: (surface: Surface) => void;
}) {
  const browser = useSharedBrowsers()!;
  const state = useSharedBrowserState();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opening = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const open = (url: string) => {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    setError(null);
    void browser
      .open(url)
      .then((tab) => {
        if (mounted.current) onRebind(surfaces.browser(browser.key(tab), false, surface.projectId));
      })
      .catch((reason) =>
        setError(reason instanceof Error ? reason.message : "The browser could not open."),
      )
      .finally(() => {
        opening.current = false;
        setBusy(false);
      });
  };
  const failure = error || state.error;
  return (
    <section className="flex h-full min-h-0 flex-col">
      <BrowserChrome>
        <Address loading={busy} initial="" onOpen={open} large={surface.pending} />
      </BrowserChrome>
      {failure && <SurfaceState kind="error" message={failure} />}
      {surface.pending || state.connected ? (
        <NewTabPage
          onOpen={open}
          loading={busy}
          description="Take control to browse a page yourself, then hand it back to Tot."
        />
      ) : (
        <SurfaceState kind="loading" label="Connecting to the browser…" />
      )}
    </section>
  );
}

export function BrowserSurfaceView({
  surface,
  onRebind,
  onCapture,
  onOpenTab,
}: {
  surface: BrowserSurface;
  onRebind: (surface: Surface) => void;
  onClose: () => void;
  onCapture: (file: File) => void;
  /** Opens a separate tab for the user while Tot keeps the one it is using. */
  onOpenTab?: (surface: Surface) => void;
}) {
  const shared = useSharedBrowsers();
  const sharedState = useSharedBrowserState();
  const { bridge, snapshot, error, run } = useDesktop();
  const tab = useDesktopTab(surface.tabId);
  if (shared && (surface.pending || surface.tabId.startsWith("t3:")))
    return !surface.pending &&
      sharedState.tabs.some((item) => shared.key(item) === surface.tabId) ? (
      <SharedBrowserView surface={surface} onRebind={onRebind} onCapture={onCapture} />
    ) : (
      <SharedBlankTab surface={surface} onRebind={onRebind} />
    );
  if (!bridge)
    return (
      <section className="flex h-full min-h-0 flex-col">
        <BrowserChrome>
          <Address
            initial={tab?.url ?? ""}
            onOpen={(url) => window.open(url, "_blank", "noopener")}
            large
          />
        </BrowserChrome>
        <BlankPage
          title="Browse in the Tot desktop app"
          description="From here, pages open in a new browser tab."
        />
      </section>
    );
  if (surface.tabId.startsWith("t3:")) {
    const previous = sharedState.tabs.find((item) => shared?.key(item) === surface.tabId);
    const status = previous?.navStatus;
    return (
      <LocalBrowserMigration
        bridge={bridge}
        initial={status && "url" in status && typeof status.url === "string" ? status.url : ""}
        onRebind={onRebind}
      />
    );
  }
  if (!tab)
    return surface.pending ? (
      <PendingBrowser
        surface={surface}
        bridge={bridge}
        snapshot={snapshot}
        error={error}
        run={run}
        onRebind={onRebind}
      />
    ) : (
      <ClosedBrowser surface={surface} bridge={bridge} error={error} onRebind={onRebind} />
    );
  const openOwnTab = () =>
    void run(async (api) => {
      const creationKey = crypto.randomUUID();
      const identified = hasCapability(snapshot, "idempotentCreate");
      const next = await api.createPreview({
        url: tab.url,
        projectId: tab.projectId,
        origin: "user",
        activate: true,
        ...(identified && { creationKey }),
      });
      const copy = next.tabs.find((item) =>
        identified ? item.creationKey === creationKey : item.id === next.activeTabId,
      );
      if (!copy || copy.id === tab.id || copy.origin !== "user")
        throw new Error("The desktop did not confirm your new browser tab.");
      onOpenTab?.(surfaces.browser(copy.id, false, copy.projectId));
      return next;
    }, tab.id);
  return (
    <OpenBrowser
      tab={tab}
      snapshot={snapshot}
      error={error}
      run={run}
      onCapture={onCapture}
      onOpenOwnTab={onOpenTab && openOwnTab}
    />
  );
}

function LocalBrowserMigration({
  bridge,
  initial,
  onRebind,
}: {
  bridge: DesktopBridge;
  initial: string;
  onRebind: (surface: Surface) => void;
}) {
  const { open, opening, error } = useNewDesktopTab(bridge, onRebind);
  return (
    <section className="flex h-full min-h-0 flex-col">
      <BrowserChrome
        navigation={{
          onReload: initial ? () => void open(initial) : undefined,
          reloadDisabled: opening,
        }}
      >
        <Address loading={opening} initial={initial} onOpen={(url) => void open(url)} large />
      </BrowserChrome>
      {error && <SurfaceState kind="error" message={error} />}
      <BlankPage
        title="Open this page here"
        description={
          initial
            ? "This tab was open on the computer running Tot. Reopen it here to browse with this computer's sign-ins."
            : "This tab was open on the computer running Tot. Enter an address above to browse here with this computer's sign-ins."
        }
      >
        {initial && (
          <div className="flex justify-center">
            <Button size="sm" disabled={opening} onClick={() => void open(initial)}>
              Reopen page
            </Button>
          </div>
        )}
      </BlankPage>
    </section>
  );
}

function deriveOpenBrowserBlank(tab: PreviewTab): boolean {
  return !tab.loading && !tab.error && blankUrl(tab.url);
}

function deriveOpenBrowserViewport(
  tab: PreviewTab,
  dragViewport: import("../../../../desktop/browser-viewport").BrowserViewport | null | undefined,
): import("../../../../desktop/browser-viewport").BrowserViewport | null {
  return tab.viewport ? (dragViewport ?? tab.viewport) : null;
}

function OpenBrowserDetails({
  sectionState,
}: {
  sectionState: {
    host: import("react").RefObject<HTMLDivElement | null>;
    layout: { width: number; height: number; scale: number } | null;
    blank: ReturnType<typeof deriveOpenBrowserBlank>;
    navigate: (url: string) => undefined;
    frozen: ReturnType<typeof usePreviewBounds>;
  };
}) {
  const { host, layout, blank, navigate, frozen } = sectionState;
  return (
    <div
      ref={host}
      className={`relative flex min-h-0 flex-col bg-background ${layout ? "shrink-0 shadow-sm ring-1 ring-border/70" : "flex-1 overflow-hidden rounded-(--tot-browser-radius)"}`}
      style={layout ? { width: layout.width, height: layout.height } : undefined}
      aria-label="Native page preview"
    >
      {blank && <NewTabPage onOpen={navigate} />}
      {frozen && (
        <img
          src={frozen}
          alt="Browser page behind the open menu"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
      )}
    </div>
  );
}
