import { useReducer } from "react";
import { createRoot } from "react-dom/client";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { Launcher } from "../../web/src/components/workbench/launcher";
import { SimulatorSurfaceView } from "../../web/src/components/workbench/simulator-surface";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import {
  closeSimulatorSession,
  useSimulatorState,
  type SimulatorState,
} from "../../web/src/hooks/use-simulator-state";
import type { ChatRpc } from "../../web/src/lib/chat/rpc";
import { ChatSession } from "../../web/src/lib/chat/session";
import { initialWorkbench, surfaces, workbenchReducer } from "../../web/src/lib/workbench";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import "../../web/src/index.css";

const host = {
  id: "ssh-mac",
  label: "Build Mac",
  kind: "ssh" as const,
  platforms: [{ platform: "ios" as const, available: true }],
  hubInstalled: true,
  agentDeviceInstalled: true,
};
const device = {
  hostId: host.id,
  id: "sim-17",
  name: "iPhone 17 Pro",
  version: "26.6",
  platform: "ios" as const,
  booted: false,
  physical: false,
};
const alternate = {
  ...device,
  id: "sim-18",
  name: "iPhone 18 Pro Max — a simulator with a long name",
};
let state: SimulatorState = {
  hosts: [],
  hostStatus: "disabled",
  hostStatuses: {},
  devices: [],
  sessions: [],
  onboardingCompleted: false,
  agentAccessEnabled: false,
  hubBasePath: "/api/device-hub",
  revision: 1,
};
let sink: ((value: SimulatorState) => void) | undefined;
const publish = (patch: Partial<SimulatorState>) => {
  state = { ...state, ...patch, revision: state.revision + 1 };
  sink?.(state);
  return state;
};
const rpc = {
  subscribeConnection(fn: (connected: boolean) => void) {
    fn(true);
    return () => {};
  },
  subscribe(_: string, _input: unknown, receive: (state: SimulatorState) => void) {
    sink = receive;
    queueMicrotask(() => receive(state));
    return {
      done: new Promise(() => {}),
      cancel() {
        sink = undefined;
      },
    };
  },
  async request(method: string, payload: Record<string, unknown>) {
    switch (method) {
      case "server.getSettings":
        return { deviceHosts: [] };
      case "server.updateSettings":
        return publish({ hosts: [host] });
      case "device.testHost":
        if (payload.target === "offline")
          throw new Error("Could not connect to this Mac over SSH.");
        if (payload.target !== "mac-user@example-mac.example.ts.net")
          throw new Error("Expected the Mac username and Tailscale hostname together.");
        return host;
      case "device.configure":
        return publish({ hostStatus: "ready", agentAccessEnabled: true });
      case "device.installIosRuntime":
        publish({ iosRuntimeSetup: { [host.id]: "installing" } });
        await new Promise<void>((finish) => {
          window.addEventListener("fixture-runtime-installed", () => finish(), { once: true });
        });
        return publish({ devices: [alternate, device], iosRuntimeSetup: { [host.id]: "ready" } });
      case "device.list":
        return state;
      case "device.open": {
        if (payload.hostId !== host.id || payload.deviceId !== device.id)
          throw new Error("Expected the selected iPhone 17 Pro on the Build Mac.");
        const opened = {
          hostId: host.id,
          threadId: "owner",
          deviceId: device.id,
          platform: "ios" as const,
          openedAt: new Date().toISOString(),
        };
        publish({ sessions: [opened], devices: [{ ...device, booted: true }] });
        return opened;
      }
      case "device.close":
        if (
          !state.sessions.some(
            (item) =>
              item.openedAt === payload.openedAt &&
              item.deviceId === payload.deviceId &&
              item.hostId === payload.hostId &&
              item.threadId === payload.threadId,
          )
        )
          throw new Error("The tab did not close the selected session.");
        document.body.dataset.sessionClosed = "true";
        return publish({ sessions: [] });
      default:
        throw new Error(method);
    }
  },
} as unknown as ChatRpc;
const session = new ChatSession("fixture", "owner", rpc, localStorage);
const store = new TotStore();
const noop = () => {};

function Fixture() {
  const snapshot = useSimulatorState(rpc);
  const [bench, dispatch] = useReducer(workbenchReducer, {
    ...initialWorkbench,
    open: true,
    surfaces: [surfaces.launcher()],
    activeId: "launcher",
  });
  const add = {
    open: (surface: ReturnType<typeof surfaces.simulator>) => dispatch({ type: "open", surface }),
    newBrowser: noop,
    desktop: true,
    connected: true,
    filesReason: null,
  };
  return (
    <div className="tot-viewport relative flex bg-background">
      <WorkbenchPanel
        overlay
        narrow
        state={bench}
        dispatch={dispatch}
        composerInset={0}
        composerHidden={false}
        add={add}
        onReturnToComposer={noop}
        onCloseSurface={(surface) => {
          if (surface.kind === "simulator") {
            void closeSimulatorSession(rpc, snapshot?.state, surface.sessionKey).then(() =>
              dispatch({ type: "close", id: surface.id }),
            );
          } else dispatch({ type: "close", id: surface.id });
        }}
        renderSurface={(surface) =>
          surface.kind === "simulator" ? (
            <SimulatorSurfaceView
              state={snapshot?.state}
              sessionKey={surface.sessionKey}
              visible
              onSelectSession={(key) =>
                dispatch({ type: "rebind", id: surface.id, surface: surfaces.simulator(key) })
              }
              onCapture={(file) => {
                document.body.dataset.captureSize = String(file.size);
              }}
            />
          ) : (
            <Launcher context={add} />
          )
        }
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={store}>
    <PreferencesProvider
      saved={{
        theme: new URLSearchParams(location.search).has("light") ? "light" : "dark",
        motion: false,
      }}
    >
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          <Fixture />
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
