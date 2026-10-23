import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  SearchIcon,
  ArrowUpRightIcon,
  MoreHorizontalIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { useStoreSelector } from "@/state/selectors";
import { surfaces, type BrowserSurface, type Surface } from "@/lib/workbench";
import {
  canCapture,
  canOpenExternal,
  hasCapability,
  type BridgeCapability,
  type DesktopBridge,
  type DesktopSnapshot,
  type PreviewCommand,
  type PreviewTab,
} from "@/lib/workbench-bridge";
import { useDesktop, useDesktopTab, type DesktopRun } from "@/state/desktop-store";
import { usePreferences } from "@/components/preferences";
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
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SurfaceState } from "./surface-state";
import { useSurfaceActive } from "./surface-active";
import { pendingBrowser, savePendingBrowser, createPendingBrowser } from "./browser-opening";
import { useSharedBrowserState, useSharedBrowsers } from "./shared-browser-context";
import { SharedBrowserView } from "./shared-browser-surface";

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
  initial,
  onOpen,
  onEdit,
  large = false,
}: {
  initial: string;
  onOpen: (url: string) => void;
  onEdit?: (text: string) => void;
  large?: boolean;
}) {
  const [text, setText] = useState(initial === "about:blank" ? "" : initial);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = useSurfaceActive();
  const { bridge } = useDesktop();
  useEffect(() => {
    if (!active) return;
    const focusAddress = () => {
      input.current?.focus();
      input.current?.select();
    };
    const stop = bridge?.subscribeBrowserFocus?.(focusAddress);
    const focus = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    document.addEventListener("keydown", focus);
    if (large) input.current?.focus();
    return () => {
      stop?.();
      document.removeEventListener("keydown", focus);
    };
  }, [active, large, bridge]);
  useEffect(() => {
    if (document.activeElement !== input.current) setText(initial === "about:blank" ? "" : initial);
  }, [initial]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const url = resolveBrowserAddress(text);
      setError(null);
      setText(url);
      onOpen(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Enter a valid address.");
    }
  };
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-1 flex-col">
      <InputGroup className="h-8 min-w-0">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          aria-label="Search or enter address"
          aria-invalid={Boolean(error)}
          value={text}
          placeholder="Search or enter address"
          spellCheck={false}
          autoCapitalize="off"
          inputMode="url"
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
          <InputGroupButton type="submit" size="icon-xs" aria-label="Go" disabled={!text.trim()}>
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
        <p role="status" className="text-ui text-muted-foreground">
          No running HTTP page was verified for this project. Enter an address above or refresh
          discovery.
        </p>
      )}
      {data?.notice && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {data.notice}
        </p>
      )}
      {data && !canOpenLocal && (
        <p role="status" className="text-ui-xs text-muted-foreground">
          These addresses belong to the service host. Automatic opening requires a matching desktop
          host. Open the newly installed Tot normally on that host, or enter an already reachable
          private URL. No ports are forwarded.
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
        <CommandGroup heading="Verified project pages">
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
function RecentPages({
  projectId,
  onOpen,
}: {
  projectId: string | null;
  onOpen: (url: string) => void;
}) {
  const recent = readRecent(projectId);
  if (!recent.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-ui-xs text-muted-foreground">Recent pages</h3>
      {recent.map((url) => (
        <button
          key={url}
          className="focus-ring truncate rounded-md px-2 py-1.5 text-left text-ui text-muted-foreground hover:bg-accent"
          onClick={() => onOpen(url)}
        >
          {url}
        </button>
      ))}
    </div>
  );
}
export function NewPage({
  projectId,
  onOpen,
  onEdit,
  address,
  discovery,
  onRetry,
  canOpenLocal,
  locked,
}: {
  projectId: string | null;
  onOpen: (url: string, explicitServer?: boolean) => void;
  onEdit: (text: string) => void;
  address: string;
  discovery: Discovery | null;
  onRetry: () => void;
  canOpenLocal: boolean;
  locked: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon-sm" aria-label="Back" disabled>
          <ArrowLeftIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Forward" disabled>
          <ArrowRightIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Reload page" disabled>
          <RotateCwIcon />
        </Button>
        <Address initial={address} onEdit={onEdit} onOpen={(url) => onOpen(url)} large />
      </div>
      <div className="flex min-h-0 flex-1 overflow-y-auto px-5 py-8">
        <div className="m-auto flex w-full max-w-md flex-col gap-5">
          <div className="flex flex-col items-center gap-2 py-5 text-center">
            <GlobeIcon className="size-7 text-muted-foreground" />
            <h2 className="text-sm font-medium">Browse with Tot</h2>
            <p className="text-ui-xs text-muted-foreground">
              Search the web or open a website above.
            </p>
          </div>
          <RecentPages projectId={null} onOpen={onOpen} />
          {projectId && (
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-ui-xs text-muted-foreground">
                Local development pages
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <DiscoveryNotes
                  discovery={discovery}
                  canOpenLocal={canOpenLocal}
                  onRetry={onRetry}
                />
                <RunningPages
                  servers={discovery?.kind === "ready" ? discovery.data.servers : []}
                  canOpenLocal={canOpenLocal}
                  onOpen={onOpen}
                />
                {projectId && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onRetry}
                    disabled={discovery?.kind === "loading" || locked}
                  >
                    Refresh running pages
                  </Button>
                )}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

const unadvertised = "This desktop version does not advertise this control.";

export function BrowserMenu({
  tab,
  web,
  unavailable,
  command,
}: {
  tab: PreviewTab;
  web: boolean;
  unavailable: (capability: BridgeCapability) => boolean;
  command: (input: PreviewCommand) => void;
}) {
  const control = (capability: BridgeCapability) => ({
    disabled: unavailable(capability),
    title: unavailable(capability) ? unadvertised : undefined,
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="More browser controls">
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem
          {...control("hardReload")}
          onSelect={() => command({ type: "hardReload", tabId: tab.id })}
        >
          Hard reload
        </DropdownMenuItem>
        <DropdownMenuItem
          {...control("devtools")}
          onSelect={() => command({ type: "devtools", tabId: tab.id })}
        >
          Developer tools
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Zoom · {Math.round((tab.zoomFactor ?? 1) * 100)}%</DropdownMenuLabel>
        {(
          [
            ["out", "Zoom out"],
            ["in", "Zoom in"],
            ["reset", "Reset zoom"],
          ] as const
        ).map(([value, label]) => (
          <DropdownMenuItem
            key={value}
            {...control("zoom")}
            onSelect={() => command({ type: "zoom", tabId: tab.id, value })}
          >
            {label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Appearance</DropdownMenuLabel>
        {(["system", "light", "dark"] as const).map((value) => (
          <DropdownMenuItem
            key={value}
            {...control("colorScheme")}
            onSelect={() => command({ type: "colorScheme", tabId: tab.id, value })}
          >
            {value[0].toUpperCase() + value.slice(1)}
            {value === (tab.colorScheme ?? "system") && (
              <CheckIcon aria-label="Selected" className="ml-auto" />
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {(["cookies", "cache"] as const).map((data) => (
          <DropdownMenuItem
            key={data}
            disabled={unavailable("clearData") || !web}
            title={unavailable("clearData") ? unadvertised : "For this site"}
            onSelect={() => command({ type: "clearData", tabId: tab.id, data })}
          >
            Clear site {data}
          </DropdownMenuItem>
        ))}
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
}: {
  tab: PreviewTab;
  snapshot: DesktopSnapshot | null;
  run: DesktopRun;
  command: (input: PreviewCommand) => void;
  onOpen: (url: string) => void;
  onCapture: (file: File) => void;
}) {
  const [capturing, setCapturing] = useState(false);
  const unavailable = (capability: BridgeCapability) => !hasCapability(snapshot, capability);
  const web = /^https?:\/\//i.test(tab.url);
  const stopUnavailable = tab.loading && unavailable("stop");
  return (
    <div
      role="toolbar"
      aria-label="Browser controls"
      className="flex shrink-0 items-center gap-1 border-b border-border/70 px-2 py-1.5 [&_svg]:size-4"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Back"
        disabled={!tab.canGoBack}
        onClick={() => command({ type: "back", tabId: tab.id })}
      >
        <ArrowLeftIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Forward"
        disabled={!tab.canGoForward}
        onClick={() => command({ type: "forward", tabId: tab.id })}
      >
        <ArrowRightIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={tab.loading ? "Stop loading" : "Reload page"}
        disabled={stopUnavailable}
        title={stopUnavailable ? unadvertised : undefined}
        onClick={() => command({ type: tab.loading ? "stop" : "reload", tabId: tab.id })}
      >
        {tab.loading ? <SquareIcon /> : <RotateCwIcon />}
      </Button>
      <Address initial={tab.url} onOpen={onOpen} />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Attach screenshot to message"
        title={canCapture(snapshot) ? "Attach screenshot" : unadvertised}
        disabled={capturing || !canCapture(snapshot) || !web}
        onClick={() => {
          setCapturing(true);
          void run(async (api) => {
            const shot = await api.capturePreview({ tabId: tab.id });
            onCapture(screenshotFile(shot.dataUrl, shot.url));
          }).finally(() => setCapturing(false));
        }}
      >
        <CameraIcon />
      </Button>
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
      <BrowserMenu tab={tab} web={web} unavailable={unavailable} command={command} />
    </div>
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
  onClose,
}: {
  surface: BrowserSurface;
  bridge: DesktopBridge;
  snapshot: DesktopSnapshot | null;
  error: string | null;
  run: DesktopRun;
  onRebind: (surface: Surface) => void;
  onClose: () => void;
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
    setOpening(true);
    void createPendingBrowser(key, session, bridge, snapshot)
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
        setOpenError("Refresh running pages before choosing this address.");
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
  return (
    <section className="flex h-full min-h-0 flex-col">
      {failure && <SurfaceState kind="error" message={failure} />}
      {surface.pending ? (
        <NewPage
          projectId={project}
          onOpen={manualOpen}
          address={session.address}
          onEdit={(text) => {
            session.manual = true;
            session.address = text;
            savePendingBrowser(key, session);
          }}
          discovery={discovery}
          onRetry={() => {
            setOpenError(null);
            setRefresh((value) => value + 1);
          }}
          canOpenLocal={canOpenLocal}
          locked={Boolean(session.creation)}
        />
      ) : (
        <SurfaceState
          kind="empty"
          title="This browser tab has closed"
          description={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => onRebind(surfaces.browser(`new-${crypto.randomUUID()}`, true))}
              >
                Open a new page
              </Button>
              <Button variant="ghost" onClick={onClose}>
                Close tab
              </Button>
            </div>
          }
        />
      )}
      {opening && <SurfaceState kind="loading" label="Opening page…" />}
    </section>
  );
}

function OpenBrowser({
  tab,
  snapshot,
  error,
  run,
  onCapture,
}: {
  tab: PreviewTab;
  snapshot: DesktopSnapshot | null;
  error: string | null;
  run: DesktopRun;
  onCapture: (file: File) => void;
}) {
  const active = useSurfaceActive();
  const host = useRef<HTMLDivElement>(null);
  const { prefs } = usePreferences();
  const frozen = usePreviewBounds(host, tab.id, active);
  useEffect(() => {
    if (active && snapshot?.activeTabId !== tab.id)
      void run((api) => api.command({ type: "activate", tabId: tab.id }));
  }, [active, tab.id, snapshot?.activeTabId, run]);
  useEffect(() => {
    if (!tab.loading && !tab.error) remember(tab.projectId, tab.url);
  }, [tab.url, tab.loading, tab.error, tab.projectId]);
  const command = (input: PreviewCommand) => void run((api) => api.command(input));
  return (
    <section className="flex h-full min-h-0 flex-col">
      <BrowserToolbar
        tab={tab}
        snapshot={snapshot}
        run={run}
        command={command}
        onOpen={(url) => command({ type: "navigate", tabId: tab.id, url })}
        onCapture={onCapture}
      />
      {tab.origin === "tot" && (
        <p className="shrink-0 px-3 py-1 text-ui-xs text-muted-foreground">
          Opened by {prefs.nickname.trim() || "Tot"} · Manual browser
        </p>
      )}
      {error && <SurfaceState kind="error" message={error} />}
      {tab.error && (
        <SurfaceState
          kind="error"
          message={tab.error}
          onRetry={() => command({ type: "reload", tabId: tab.id })}
        />
      )}
      <div
        ref={host}
        className="relative min-h-0 flex-1 bg-background"
        aria-label="Native page preview"
      >
        {frozen && (
          <img
            src={frozen}
            alt="Browser page behind the open menu"
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
        )}
      </div>
    </section>
  );
}

export function BrowserSurfaceView({
  surface,
  onRebind,
  onClose,
  onCapture,
}: {
  surface: BrowserSurface;
  onRebind: (surface: Surface) => void;
  onClose: () => void;
  onCapture: (file: File) => void;
}) {
  const shared = useSharedBrowsers();
  const sharedState = useSharedBrowserState();
  const { bridge, snapshot, error, run } = useDesktop();
  const tab = useDesktopTab(surface.tabId);
  if (shared && !bridge && (surface.pending || surface.tabId.startsWith("t3:")))
    return <SharedBrowserView surface={surface} onRebind={onRebind} onCapture={onCapture} />;
  if (!bridge)
    return (
      <div className="flex h-full flex-col gap-4 p-5">
        <SurfaceState
          kind="empty"
          title="Previews run in the Tot desktop app"
          description="Open the address in a new browser tab from here."
        />
        <Address
          initial={tab?.url ?? ""}
          onOpen={(url) => window.open(url, "_blank", "noopener")}
          large
        />
      </div>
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
    return (
      <PendingBrowser
        surface={surface}
        bridge={bridge}
        snapshot={snapshot}
        error={error}
        run={run}
        onRebind={onRebind}
        onClose={onClose}
      />
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {snapshot?.browserError && (
        <p role="status" className="border-b p-2 text-xs text-muted-foreground">
          Tot browser connection: {snapshot.browserError}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <OpenBrowser tab={tab} snapshot={snapshot} error={error} run={run} onCapture={onCapture} />
      </div>
    </div>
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
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const open = async (url: string) => {
    if (opening) return;
    setOpening(true);
    try {
      const next = await bridge.createPreview({ url, activate: true });
      if (!next.activeTabId) throw new Error("The local tab did not open.");
      onRebind(surfaces.browser(next.activeTabId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open this page.");
    } finally {
      setOpening(false);
    }
  };
  return (
    <div className="flex h-full flex-col gap-4 p-5">
      <SurfaceState
        kind="empty"
        title="Open this page on this computer"
        description="This older tab ran on your Tot host. Reopen its address here to browse locally with this computer's logins."
      />
      <Address initial={initial} onOpen={(url) => void open(url)} large />
      {initial && (
        <Button disabled={opening} onClick={() => void open(initial)}>
          Open on this computer
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
