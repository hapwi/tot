import { useEffect, useState } from "react";
import type { ChatMethods } from "../../../src/shared/chat-contracts";
import type { ChatRpc } from "@/lib/chat/rpc";

export type SimulatorState = ChatMethods["subscribeDeviceState"]["event"];
export type SimulatorSession = SimulatorState["sessions"][number];

export const iosSimulator = (device: SimulatorState["devices"][number]) =>
  device.platform === "ios" && !device.physical;

export const simulatorSessionKey = (session: SimulatorSession) =>
  JSON.stringify([session.hostId, session.deviceId, session.threadId, session.openedAt]);

export function simulatorSessions(state: SimulatorState | null | undefined) {
  return (
    state?.sessions.filter((session) =>
      state.devices.some(
        (device) =>
          iosSimulator(device) &&
          device.hostId === session.hostId &&
          device.id === session.deviceId,
      ),
    ) ?? []
  );
}

export function activeSimulatorSession(state: SimulatorState | null | undefined, key?: string) {
  const sessions = simulatorSessions(state);
  return key ? sessions.find((item) => simulatorSessionKey(item) === key) : sessions.at(-1);
}

export async function closeSimulatorSession(
  rpc: ChatRpc | undefined,
  state: SimulatorState | null | undefined,
  key?: string,
) {
  const session = activeSimulatorSession(state, key);
  if (!rpc || !session) return;
  const { threadId, hostId, deviceId, openedAt } = session;
  await rpc.request("device.close", { threadId, hostId, deviceId, openedAt }, { mutation: true });
}

export function useSimulatorState(rpc: ChatRpc | null) {
  const [snapshot, setSnapshot] = useState<{
    rpc: ChatRpc;
    state: SimulatorState | null;
    error: string | null;
  }>();
  useEffect(() => {
    if (!rpc) return;
    let active = true;
    let stream: ReturnType<typeof subscribe> | undefined;
    const subscribe = () => {
      return rpc.subscribe("subscribeDeviceState", {}, (state) => {
        if (active) setSnapshot({ rpc, state, error: null });
      });
    };
    const start = () => {
      if (!active || stream) return;
      stream = subscribe();
      void stream.done
        .catch((cause: unknown) => {
          if (active)
            setSnapshot((previous) => ({
              rpc,
              state: previous?.rpc === rpc ? previous.state : null,
              error: cause instanceof Error ? cause.message : "Simulator connection ended.",
            }));
        })
        .finally(() => {
          stream = undefined;
        });
    };
    const unsubscribe = rpc.subscribeConnection((connected) => {
      if (connected) start();
    });
    start();
    return () => {
      active = false;
      unsubscribe();
      stream?.cancel();
    };
  }, [rpc]);
  return snapshot?.rpc === rpc ? snapshot : undefined;
}
