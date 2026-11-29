import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RefreshCwIcon, SmartphoneIcon } from "@/components/icons";
import { useDirectChat } from "@/components/chat/chat-context";
import { SimulatorDisplay } from "./simulator-display";
import {
  activeSimulatorSession,
  iosSimulator,
  simulatorSessions,
  simulatorSessionKey,
  type SimulatorState,
} from "@/hooks/use-simulator-state";

const iosVersion = (version: string) => (/^iOS\b/i.test(version) ? version : `iOS ${version}`);

export function SimulatorSurfaceView({
  state,
  error,
  sessionKey,
  visible,
  onCapture,
  onSelectSession,
}: {
  state: SimulatorState | null | undefined;
  error?: string | null;
  sessionKey?: string;
  visible: boolean;
  onCapture: (file: File) => void;
  onSelectSession: (key: string) => void;
}) {
  const chat = useDirectChat();
  const rpc = chat?.thread.rpc;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string>();
  const [target, setTarget] = useState("");
  const [macUser, setMacUser] = useState("");
  const [useSshAlias, setUseSshAlias] = useState(false);
  const [deviceKey, setDeviceKey] = useState("");
  const [setup, setSetup] = useState(false);
  const [discovered, setDiscovered] = useState(false);
  const [preparedHosts, setPreparedHosts] = useState<string[]>([]);

  const enabled = state !== null && state !== undefined && state.hostStatus !== "disabled";
  const devices = state?.devices.filter(iosSimulator) ?? [];
  const sessions = simulatorSessions(state);
  const selected = activeSimulatorSession(state, sessionKey);
  const device = devices.find(
    ({ hostId, id }) => hostId === selected?.hostId && id === selected?.deviceId,
  );
  const iosHosts =
    state?.hosts.filter((host) =>
      host.platforms.some((platform) => platform.platform === "ios" && platform.available),
    ) ?? [];
  const runtimeSetups = iosHosts.flatMap((entry) => {
    const phase = state?.iosRuntimeSetup?.[entry.id];
    return phase && phase !== "ready" ? [{ ...entry, phase }] : [];
  });
  const runtimeReady = iosHosts.some(
    (entry) => state?.iosRuntimeSetup?.[entry.id] === "ready" || preparedHosts.includes(entry.id),
  );
  const localPlatform = state?.hosts
    .find((item) => item.id === "local")
    ?.platforms.find((platform) => platform.platform === "ios");
  const host = iosHosts.find((candidate) => candidate.id === device?.hostId);
  const issues =
    state?.hosts.flatMap((entry) => {
      const detail = state.hostStatuses[entry.id];
      return detail?.status === "failed" && detail.detail
        ? [`${entry.label}: ${detail.detail}`]
        : [];
    }) ?? [];
  const listing = iosHosts.some((entry) => {
    const status = state?.hostStatuses[entry.id]?.status;
    return status === "installing" || status === "starting";
  });

  useEffect(() => {
    if (sessionKey) setSetup(false);
  }, [sessionKey]);

  useEffect(() => {
    if (!rpc || !enabled || !visible || discovered) return;
    let active = true;
    void rpc.request("device.list", {}, { timeoutMs: 180_000 }).then(
      () => {
        if (active) setDiscovered(true);
      },
      (cause: unknown) => {
        if (!active) return;
        setDiscovered(true);
        setActionError(cause instanceof Error ? cause.message : "Could not find simulators.");
      },
    );
    return () => {
      active = false;
    };
  }, [rpc, enabled, visible, discovered]);

  const act = async (label: string, run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(label);
    setActionError(undefined);
    try {
      await run();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The simulator operation failed.");
    } finally {
      setBusy(null);
    }
  };

  if (!chat || !rpc || !state || error) {
    return (
      <div
        className="grid h-full place-content-center px-5 text-center text-sm text-muted-foreground"
        role="status"
      >
        {error
          ? `Simulator unavailable. ${error}`
          : !rpc
            ? "Connect to Tot to use a simulator."
            : "Connecting to Tot’s simulators…"}
      </div>
    );
  }

  const refresh = () => rpc.request("device.list", {}, { timeoutMs: 180_000 });
  const configure = (on: boolean, agents: boolean) =>
    rpc.request(
      "device.configure",
      {
        enabled: on,
        agentAccessEnabled: agents,
        onboardingCompleted: on,
      },
      { mutation: true },
    );
  const connect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = target.trim();
    const user = macUser.trim();
    if (!address || (!useSshAlias && !user)) return;
    void act("Checking Mac connection…", async () => {
      if (
        !/^[a-z\d][a-z\d._-]*$/i.test(address) ||
        (!useSshAlias && !/^[a-z\d_][a-z\d_.-]*$/i.test(user))
      )
        throw new Error(
          "Use the Mac’s short username and Tailscale hostname, without a URL or spaces.",
        );
      const ssh = useSshAlias ? address : `${user}@${address}`;
      const settings = await rpc.request("server.getSettings", {});
      const hosts = settings.deviceHosts ?? [];
      const existing = hosts.find((item) => item.target === ssh);
      const id = [...crypto.getRandomValues(new Uint8Array(12))]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      const candidate = existing ?? { id: `mac-${id}`, label: address, target: ssh };
      const checked = await rpc
        .request("device.testHost", candidate, { timeoutMs: 50_000 })
        .catch((cause: unknown) => {
          if (
            !(cause instanceof Error) ||
            cause.message !== "Tot rejected the conversation request."
          )
            throw cause;
          throw new Error(
            "The Tot host couldn’t verify SSH access to this Mac. Check the Mac username, Remote Login, and that the host can sign in over Tailscale without a password prompt.",
          );
        });
      const ios = checked.platforms.find((item) => item.platform === "ios");
      if (!ios?.available)
        throw new Error(ios?.reason ?? "Xcode could not be reached on this Mac.");
      if (!existing)
        await rpc.request(
          "server.updateSettings",
          { patch: { deviceHosts: [...hosts, candidate] } },
          { mutation: true },
        );
      setDiscovered(true); // The connection flow owns the first scan.
      if (!enabled) await configure(true, state.agentAccessEnabled);
      await refresh();
      setTarget("");
      setMacUser("");
      setSetup(false);
    });
  };
  const nextDevice =
    devices.find((entry) => JSON.stringify([entry.hostId, entry.id]) === deviceKey) ?? devices[0];

  return (
    <section
      aria-label="iOS Simulator"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <SmartphoneIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-medium">{device?.name ?? "iOS Simulator"}</h2>
            {device && (
              <p className="truncate text-ui text-muted-foreground">
                {`${iosVersion(device.version)} · ${host?.label ?? "Mac"}`}
                {selected?.openedBy === "agent" ? " · Agent session" : ""}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            aria-expanded={setup}
            onClick={() => setSetup((value) => !value)}
          >
            Setup
          </Button>
        </div>
      </header>
      {(busy || actionError) && (
        <div
          role={actionError ? "alert" : "status"}
          className="shrink-0 border-b px-4 py-2 text-ui text-muted-foreground"
        >
          {actionError ?? busy}
        </div>
      )}
      {(sessions.length > 1 || (sessions.length > 0 && !selected)) && (
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2 text-ui text-muted-foreground">
          Session
          <Select
            value={selected ? simulatorSessionKey(selected) : ""}
            onValueChange={onSelectSession}
          >
            <SelectTrigger
              aria-label="Session"
              size="sm"
              className="min-w-0 flex-1 text-foreground"
            >
              <SelectValue placeholder="Choose a session" />
            </SelectTrigger>
            <SelectContent
              align="start"
              position="popper"
              className="max-w-(--radix-select-content-available-width)"
            >
              <SelectGroup>
                {sessions.map((item) => {
                  const screen = devices.find(
                    (entry) => entry.id === item.deviceId && entry.hostId === item.hostId,
                  );
                  const key = simulatorSessionKey(item);
                  return (
                    <SelectItem key={key} value={key} className="wrap-anywhere">
                      {screen?.name} · {item.openedBy === "agent" ? "Agent session" : "Your session"} ·{" "}
                      {new Date(item.openedAt).toLocaleTimeString()}
                    </SelectItem>
                  );
                })}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
      {setup || !device ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div className="mx-auto flex max-w-sm flex-col gap-5">
            {enabled && nextDevice && (
              <div className="space-y-3">
                <h3 className="text-sm font-medium">Open an iPhone</h3>
                <div className="flex items-center gap-2">
                  <Select
                    value={JSON.stringify([nextDevice.hostId, nextDevice.id])}
                    onValueChange={setDeviceKey}
                  >
                    <SelectTrigger aria-label="iPhone simulator" className="min-w-0 flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent
                      align="start"
                      position="popper"
                      className="max-w-(--radix-select-content-available-width)"
                    >
                      <SelectGroup>
                        {devices.map((entry) => {
                          const key = JSON.stringify([entry.hostId, entry.id]);
                          return (
                            <SelectItem key={key} value={key} className="wrap-anywhere">
                              {entry.name} · {iosVersion(entry.version)} ·{" "}
                              {iosHosts.find((candidate) => candidate.id === entry.hostId)?.label}
                            </SelectItem>
                          );
                        })}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Button
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void act(`Opening ${nextDevice.name}…`, async () => {
                        const opened = await rpc.request(
                          "device.open",
                          {
                            threadId: chat.thread.threadId,
                            hostId: nextDevice.hostId,
                            deviceId: nextDevice.id,
                            platform: "ios",
                          },
                          { mutation: true, timeoutMs: 240_000 },
                        );
                        onSelectSession(simulatorSessionKey(opened));
                        setSetup(false);
                      })
                    }
                  >
                    Open
                  </Button>
                </div>
              </div>
            )}
            {!enabled && (
              <div className="space-y-2">
                <h3 className="text-base font-medium">Test iOS without installing on your phone</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Use Xcode on this Mac or connect another Mac over SSH. Tot shows the live screen
                  here.
                </p>
                {localPlatform?.available ? (
                  <Button
                    size="sm"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void act("Setting up this Mac…", async () => {
                        setDiscovered(true);
                        await configure(true, state.agentAccessEnabled);
                        await refresh();
                      })
                    }
                  >
                    Use this Mac
                  </Button>
                ) : (
                  <p className="text-ui text-muted-foreground">{localPlatform?.reason}</p>
                )}
              </div>
            )}
            {enabled && !devices.length && (
              <div className="space-y-2 rounded-lg border px-4 py-3">
                <h3 className="text-sm font-medium">
                  {runtimeSetups.length
                    ? "Setting up the iOS runtime"
                    : listing || !discovered
                      ? "Finding iPhones…"
                      : iosHosts.length
                        ? "No iPhones available yet"
                        : "Connect a Mac with Xcode"}
                </h3>
                <p className="text-ui leading-relaxed text-muted-foreground">
                  {runtimeSetups.length
                    ? "Xcode runs the download and installation on the Mac. The Mac must stay awake and connected."
                    : listing || !discovered
                      ? "Tot starts the device helpers on your Mac the first time you use them."
                      : iosHosts.length
                        ? runtimeReady
                          ? "The runtime is ready. In Xcode’s Device Hub, add an iPhone under Simulators, then check again. A paired physical phone won’t appear here."
                          : "Install the iOS runtime from Apple on your Mac. This is a large download."
                        : "Complete Xcode’s first launch on the Mac, then check the connection below."}
                </p>
                {runtimeSetups.map(({ id, label, phase }) => (
                  <p key={id} role="status" className="flex items-center gap-2 text-ui">
                    <RefreshCwIcon className="size-3.5 motion-safe:animate-spin" />
                    {label}:{" "}
                    {phase === "checking"
                      ? "Checking installed runtimes"
                      : phase === "verifying"
                        ? "Verifying the installation"
                        : "Xcode is downloading or installing the runtime"}
                  </p>
                ))}
                <div className="flex flex-wrap gap-2">
                  {!listing &&
                    discovered &&
                    iosHosts
                      .filter(
                        (entry) =>
                          !preparedHosts.includes(entry.id) && !state.iosRuntimeSetup?.[entry.id],
                      )
                      .map((entry) => (
                        <Button
                          key={entry.id}
                          size="sm"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void act(`Preparing the iOS runtime on ${entry.label}…`, async () => {
                              await rpc.request(
                                "device.installIosRuntime",
                                { hostId: entry.id },
                                { mutation: true, timeoutMs: 1_860_000 },
                              );
                              setPreparedHosts((previous) => [...previous, entry.id]);
                              await refresh();
                            })
                          }
                        >
                          Install iOS runtime{iosHosts.length > 1 ? ` · ${entry.label}` : ""}
                        </Button>
                      ))}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy) || listing}
                    onClick={() => void act("Checking simulators…", refresh)}
                  >
                    <RefreshCwIcon /> Check again
                  </Button>
                </div>
              </div>
            )}
            {issues.map((issue) => (
              <p key={issue} role="status" className="text-ui text-muted-foreground">
                {issue}
              </p>
            ))}
            <form onSubmit={connect} className="space-y-2.5">
              <div>
                <h3 className="text-sm font-medium">Connect a Mac over Tailscale</h3>
                <p className="mt-1 text-ui text-muted-foreground">
                  Put the Tot host and Mac on the same tailnet. Enable Remote Login on the Mac and
                  allow SSH access from the Tot host. Set up Xcode, Node.js 22 or newer, and npm on
                  the Mac.
                </p>
              </div>
              <label className="flex items-center gap-2 text-ui">
                <input
                  type="checkbox"
                  checked={useSshAlias}
                  disabled={Boolean(busy)}
                  onChange={(event) => setUseSshAlias(event.target.checked)}
                />
                Use an existing SSH alias on the Tot host
              </label>
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-40 flex-1 space-y-1 text-ui">
                  <span>{useSshAlias ? "SSH alias" : "Mac’s Tailscale hostname"}</span>
                  <Input
                    id="tot-simulator-mac"
                    value={target}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={useSshAlias ? "mac" : "my-mac.example.ts.net"}
                    onChange={(event) => setTarget(event.target.value)}
                    required
                  />
                </label>
                {!useSshAlias && (
                  <label className="min-w-28 flex-1 space-y-1 text-ui">
                    <span>Mac username</span>
                    <Input
                      value={macUser}
                      onChange={(event) => setMacUser(event.target.value)}
                      placeholder="Short account name"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </label>
                )}
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy) || !target.trim() || (!useSshAlias && !macUser.trim())}
                >
                  Test & connect
                </Button>
              </div>
            </form>
            {enabled && (
              <label className="flex items-start gap-2.5 border-t pt-4 text-sm">
                <input
                  type="checkbox"
                  checked={state.agentAccessEnabled}
                  disabled={Boolean(busy)}
                  className="mt-0.5 size-4 accent-primary"
                  onChange={(event) =>
                    void act("Updating agent access…", () => configure(true, event.target.checked))
                  }
                />
                <span>
                  Let Tot, project bots, and workers control simulators
                  <span className="mt-1 block text-ui text-muted-foreground">
                    They can launch an app, interact with it, and capture test evidence.
                  </span>
                </span>
              </label>
            )}
          </div>
        </div>
      ) : (
        visible && (
          <SimulatorDisplay
            key={simulatorSessionKey(selected!)}
            hostId={device.hostId}
            deviceId={device.id}
            name={device.name}
            basePath={state.hubBasePath}
            hostFailure={state.hostStatuses[device.hostId]?.status === "failed"
              ? `Mac connection needs attention. ${state.hostStatuses[device.hostId]?.detail || "Check the simulator host in Setup."}` : undefined}
            onCheckHost={() => { setSetup(true); void act("Checking Mac connection…", refresh); }}
            onCapture={onCapture}
          />
        )
      )}
    </section>
  );
}
