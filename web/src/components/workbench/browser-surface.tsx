import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import type { Project } from "@/lib/api";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { useStoreSelector } from "@/state/selectors";
import { surfaces, type BrowserSurface, type Surface } from "@/lib/workbench";
import {
  canCapture,
  canOpenExternal,
  hasCapability,
  type BridgeCapability,
  type PreviewCommand,
} from "@/lib/workbench-bridge";
import { useDesktop, useDesktopTab } from "@/state/desktop-store";
import { usePreferences } from "@/components/preferences";
import { usePreviewBounds } from "@/hooks/use-desktop-preview";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
function normalized(raw: string) {
  const value = raw.trim();
  const host = value.split(/[/?#]/)[0];
  const url = new URL(
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
      ? value
      : `${/^(localhost|127\.|\[::1\])|:\d+(?:[/?#]|$)/i.test(host) ? "http" : "https"}://${value}`,
  );
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Enter an http or https address without credentials.");
  return url.href;
}
function Address({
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
  useEffect(() => {
    if (document.activeElement !== input.current) setText(initial === "about:blank" ? "" : initial);
  }, [initial]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const url = normalized(text);
      setError(null);
      setText(url);
      onOpen(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Enter a valid address.");
    }
  };
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 gap-2">
        <Input
          ref={input}
          aria-label="Address"
          aria-invalid={Boolean(error)}
          value={text}
          placeholder="Enter a website or local server address"
          spellCheck={false}
          autoCapitalize="off"
          inputMode="url"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setText(event.target.value);
            onEdit?.(event.target.value);
          }}
          className="h-8 min-w-0 font-mono text-ui-xs"
        />
        {large && (
          <Button type="submit" size="sm" disabled={!text.trim()}>
            Open
          </Button>
        )}
      </div>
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
    return (JSON.parse(localStorage.getItem(recentKey()) ?? "{}")[projectId ?? "__none__"] ?? [])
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
function ProjectSelect({
  projectId,
  projects,
  onProject,
  disabled = false,
}: {
  projectId: string | null;
  projects: Project[];
  onProject: (id: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <Select
      value={projectId ?? "__none__"}
      onValueChange={(id) => onProject(id === "__none__" ? null : id)}
      disabled={disabled}
    >
      <SelectTrigger size="sm" aria-label="Preview project" className="min-w-0 max-w-full">
        <SelectValue placeholder="Project" />
      </SelectTrigger>
      <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
        <SelectGroup>
          <SelectItem value="__none__">No project</SelectItem>
          {projectId && !projects.some((project) => project.id === projectId) && (
            <SelectItem value={projectId} disabled>
              Project unavailable
            </SelectItem>
          )}
          {projects.map((project) => (
            <SelectItem
              key={project.id}
              value={project.id}
              className="whitespace-normal [overflow-wrap:anywhere]"
            >
              {project.title}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
function NewPage({
  projectId,
  projects,
  onProject,
  onOpen,
  onEdit,
  address,
  discovery,
  onRetry,
  canOpenLocal,
  locked,
}: {
  projectId: string | null;
  projects: Project[];
  onProject: (id: string | null) => void;
  onOpen: (url: string, explicitServer?: boolean) => void;
  onEdit: (text: string) => void;
  address: string;
  discovery: Discovery | null;
  onRetry: () => void;
  canOpenLocal: boolean;
  locked: boolean;
}) {
  const recent = readRecent(projectId);
  const data = discovery?.kind === "ready" ? discovery.data : null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-5 py-8">
      <div className="m-auto flex w-full max-w-md flex-col gap-4">
        <GlobeIcon className="size-7 text-muted-foreground" />
        <h2 className="text-sm font-semibold">{projectId ? "Project preview" : "Open a page"}</h2>
        <ProjectSelect
          projectId={projectId}
          projects={projects}
          onProject={onProject}
          disabled={locked}
        />
        <Address initial={address} onEdit={onEdit} onOpen={(url) => onOpen(url)} large />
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
            These addresses belong to the service host. Automatic opening requires a matching
            desktop host. Open the newly installed Tot normally on that host, or enter an already
            reachable private URL. No ports are forwarded.
          </p>
        )}
        {Boolean(data?.servers.length) && (
          <Command className="h-auto min-h-0 rounded-lg border">
            <CommandInput placeholder="Choose a running page…" />
            <CommandList className="max-h-60 overscroll-contain">
              <CommandEmpty>No matching pages.</CommandEmpty>
              <CommandGroup heading="Verified project pages">
                {data!.servers.map((server) => (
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
        )}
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
        {recent.length > 0 && (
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
        )}
        <p className="text-ui-xs text-muted-foreground">
          Manual browser. Tot can open a page on request; agents cannot drive this browser.
        </p>
      </div>
    </div>
  );
}

export function BrowserSurfaceView({
  surface,
  projects,
  onRebind,
  onClose,
  onCapture,
}: {
  surface: BrowserSurface;
  projects: Project[];
  onRebind: (surface: Surface) => void;
  onClose: () => void;
  onCapture: (file: File) => void;
}) {
  const { bridge, snapshot, error, run } = useDesktop();
  const tab = useDesktopTab(surface.tabId);
  const active = useSurfaceActive();
  const host = useRef<HTMLDivElement>(null);
  const identity = useStoreSelector(
    (state) => `${state.meta?.instanceId ?? ""}:${state.meta?.connection?.environmentId ?? ""}`,
  );
  const key = `${identity}:${surface.tabId}`;
  const session = pendingBrowser(key, surface.id, surface.projectId);
  const projectId = session.projectId;
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const live = useRef({ key, active, mounted: true });
  useLayoutEffect(() => {
    live.current = { key, active, mounted: true };
    return () => {
      live.current.mounted = false;
    };
  }, [key, active]);
  const project = session.projectId;
  const localHost = snapshot?.previewHost;
  const canOpenLocal = Boolean(
    localHost?.locality === "service-host" &&
    `${localHost.instanceId}:${localHost.environmentId}` === identity &&
    hasCapability(snapshot, "idempotentCreate"),
  );
  const [capturing, setCapturing] = useState(false);
  const [opening, setOpening] = useState(false);
  const { prefs } = usePreferences();
  usePreviewBounds(host, tab?.id ?? null, active, bridge);
  useEffect(() => {
    if (active && tab && snapshot?.activeTabId !== tab.id)
      void run((api) => api.command({ type: "activate", tabId: tab.id }));
  }, [active, tab?.id, snapshot?.activeTabId, run]);
  useEffect(() => {
    if (tab && !tab.loading && !tab.error) remember(tab.projectId, tab.url);
  }, [tab?.url, tab?.loading, tab?.error, tab?.projectId]);
  const command = (input: PreviewCommand) => void run((api) => api.command(input));
  const unavailable = (capability: BridgeCapability) => !hasCapability(snapshot, capability);
  const reason = "This desktop version does not advertise this control.";
  const open = (url: string, automatic = false) => {
    if (tab) {
      command({ type: "navigate", tabId: tab.id, url });
      return;
    }
    if (!bridge || session.cancelled || session.navigation) return;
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
  useEffect(() => {
    if (
      !bridge ||
      !surface.pending ||
      tab ||
      !active ||
      !project ||
      !identity.split(":").every(Boolean)
    )
      return;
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
  }, [bridge, surface.pending, tab?.id, active, project, identity, refresh]);
  useEffect(() => {
    if (!surface.pending || tab || !active || session.cancelled) return;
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
    if (session.manual || !canOpenLocal || discovery?.kind !== "ready") return;
    const data = discovery.data;
    if (
      data.projectId !== project ||
      `${data.instanceId}:${data.environmentId}` !== identity ||
      data.incomplete ||
      !data.expiresAt ||
      data.expiresAt < Date.now()
    )
      return;
    const previous = preferred(data.scopeKey);
    const chosen =
      data.servers.find((server) => server.url === previous) ??
      (data.servers.length === 1 ? data.servers[0] : null);
    if (chosen?.verified === "html" && chosen.access === "service-host-loopback")
      open(chosen.url, true);
  }, [
    discovery,
    active,
    canOpenLocal,
    project,
    identity,
    session,
    snapshot,
    tab?.id,
    surface.pending,
  ]);
  const setProject = (id: string | null) => {
    if (session.creation) return;
    session.projectId = id;
    savePendingBrowser(key, session);
    setDiscovery(null);
    onRebind({ ...surface, projectId: id });
  };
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
  if (!tab)
    return (
      <section className="flex h-full min-h-0 flex-col">
        {(openError || error) && <SurfaceState kind="error" message={openError || error!} />}
        {surface.pending ? (
          <NewPage
            projectId={projectId}
            projects={projects}
            onProject={setProject}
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
              <Button variant="outline" onClick={onClose}>
                Close tab
              </Button>
            }
          />
        )}
        {opening && <SurfaceState kind="loading" label="Opening page…" />}
      </section>
    );
  const web = /^https?:\/\//i.test(tab.url);
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div
        role="toolbar"
        aria-label="Browser controls"
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 p-2 [&_svg]:size-4"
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
          disabled={tab.loading && unavailable("stop")}
          title={tab.loading && unavailable("stop") ? reason : undefined}
          onClick={() => command({ type: tab.loading ? "stop" : "reload", tabId: tab.id })}
        >
          {tab.loading ? <SquareIcon /> : <RotateCwIcon />}
        </Button>
        <Address initial={tab.url} onOpen={open} />
        <ProjectSelect
          projectId={tab.projectId}
          projects={projects}
          disabled={unavailable("setProject")}
          onProject={(id) => command({ type: "setProject", tabId: tab.id, projectId: id })}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Attach screenshot to message"
          title={canCapture(snapshot) ? "Attach screenshot" : reason}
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
          title={canOpenExternal(snapshot) ? "Open externally" : reason}
          disabled={!canOpenExternal(snapshot) || !web}
          onClick={() => void run((api) => api.openExternal({ url: tab.url }))}
        >
          <ExternalLinkIcon />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More browser controls">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuItem
              disabled={unavailable("hardReload")}
              title={unavailable("hardReload") ? reason : undefined}
              onSelect={() => command({ type: "hardReload", tabId: tab.id })}
            >
              Hard reload
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={unavailable("devtools")}
              title={unavailable("devtools") ? reason : undefined}
              onSelect={() => command({ type: "devtools", tabId: tab.id })}
            >
              Developer tools
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Zoom · {Math.round((tab.zoomFactor ?? 1) * 100)}%</DropdownMenuLabel>
            {(["out", "in", "reset"] as const).map((value) => (
              <DropdownMenuItem
                key={value}
                disabled={unavailable("zoom")}
                title={unavailable("zoom") ? reason : undefined}
                onSelect={() => command({ type: "zoom", tabId: tab.id, value })}
              >
                {value === "out" ? "Zoom out" : value === "in" ? "Zoom in" : "Reset zoom"}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Appearance</DropdownMenuLabel>
            {(["system", "light", "dark"] as const).map((value) => (
              <DropdownMenuItem
                key={value}
                disabled={unavailable("colorScheme")}
                title={unavailable("colorScheme") ? reason : undefined}
                onSelect={() => command({ type: "colorScheme", tabId: tab.id, value })}
              >
                {value === (tab.colorScheme ?? "system") ? "✓ " : ""}
                {value[0].toUpperCase() + value.slice(1)}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            {(["cookies", "cache"] as const).map((data) => (
              <DropdownMenuItem
                key={data}
                disabled={unavailable("clearData") || !web}
                title={unavailable("clearData") ? reason : "For this site"}
                onSelect={() => command({ type: "clearData", tabId: tab.id, data })}
              >
                Clear site {data}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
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
      />
    </section>
  );
}
