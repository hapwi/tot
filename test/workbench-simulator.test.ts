import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkbenchSimulator } from "../src/chat/workbench-simulator.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";
import type { ChatEvent47, ChatOutput45 } from "../src/shared/chat-contracts.ts";

function harness() {
  let subscriber: ((state: ChatEvent47) => void) | undefined;
  let environment = "workbench-fixture";
  let allowed = true;
  const mac = { id: "registered-mac", label: "Mac", platforms: [{ platform: "ios", available: true }] };
  const state = {
    hosts: [mac],
    hostStatus: "ready",
    hostStatuses: {},
    devices: [
      { hostId: mac.id, id: "ios-simulator", name: "iPhone", version: "18.0", booted: true, platform: "ios", physical: false },
      { hostId: mac.id, id: "ios-physical", name: "Personal device", version: "18.0", booted: true, platform: "ios", physical: true },
    ],
    sessions: [] as ChatOutput45[],
    onboardingCompleted: true,
    agentAccessEnabled: false,
    hubBasePath: "/api/device-hub",
    revision: 1,
  } as ChatEvent47;
  const requests: { tag: string; input: unknown }[] = [];
  const sent: Uint8Array[] = [];
  const publish = () => subscriber?.({ ...state, sessions: [...state.sessions] });
  const rpc = {
    runtime() { return { environmentId: environment }; },
    request(tag: string, input: Record<string, unknown>, options?: { signal?: AbortSignal; onItem?: (state: ChatEvent47) => void }) {
      requests.push({ tag, input });
      if (tag === "subscribeDeviceState") {
        subscriber = options?.onItem;
        publish();
        return new Promise((resolve) => options?.signal?.addEventListener("abort", resolve, { once: true }));
      }
      if (tag === "device.open") {
        const session = { ...input, openedAt: "2026-12-02T20:00:00.000Z" } as ChatOutput45;
        state.sessions = [session];
        publish();
        return Promise.resolve(session);
      }
      if (tag === "device.close") {
        state.sessions = [];
        publish();
        return Promise.resolve(null);
      }
      throw new Error(`unexpected request ${tag}`);
    },
    async simulatorInput() {
      const socket = Object.assign(new EventTarget(), {
        readyState: WebSocket.OPEN,
        bufferedAmount: 0,
        send(data: Uint8Array) { sent.push(data); },
        close() { socket.dispatchEvent(new Event("close")); },
      });
      setTimeout(() => socket.dispatchEvent(new MessageEvent("message", {
        data: new Uint8Array([0x83]).buffer,
      })), 1);
      return socket;
    },
  } as unknown as T3ChatClient;
  const bridge = new WorkbenchSimulator(rpc, () => "tot-fixture-conversation");
  const owner = { owner: "device:one", active: () => allowed, canControl: true };
  const readonly = { ...owner, owner: "device:two", canControl: false };
  const peer = { ...owner, owner: "device:two" };
  return { bridge, owner, readonly, peer, requests, sent, state, publish,
    revoke: () => { allowed = false; },
    changeEnvironment: () => { environment = "replacement"; },
  };
}

const opener = { action: "open", hostId: "registered-mac", deviceId: "ios-simulator" };
const sessionId = (reply: object) => (reply as { sessionId: string }).sessionId;

test("Rune simulator opens only a listed iOS simulator and guards the exact viewer session", async () => {
  const f = harness();
  assert.deepEqual((await f.bridge.inventory(f.readonly)).devices.map(({ id }) => id), ["ios-simulator"]);
  await assert.rejects(f.bridge.operate(opener, f.readonly), /full control/);
  await assert.rejects(f.bridge.operate({ ...opener, deviceId: "ios-physical" }, f.owner), /listed iOS simulator/);
  const id = sessionId(await f.bridge.operate(opener, f.owner));
  assert.ok(id);
  assert.deepEqual(f.requests.find(({ tag }) => tag === "device.open")?.input, {
    hostId: "registered-mac", deviceId: "ios-simulator", threadId: "tot-fixture-conversation", platform: "ios", openedBy: "user",
  });
  await assert.rejects(f.bridge.operate(opener, f.peer), /another Tot viewer/);
  await assert.rejects(f.bridge.operate({ action: "input", type: "home", sessionId: id }, f.peer), /no longer open/);
  await assert.rejects(f.bridge.operate({ action: "input", type: "touch", phase: "begin", x: -1, y: 0.5, sessionId: id }, f.owner), /within the screen/);
  assert.deepEqual(await f.bridge.operate({ action: "input", type: "home", sessionId: id }, f.owner), { accepted: true });
  assert.deepEqual([...f.sent[0]!], [...Buffer.from([0x04]), ...Buffer.from('{"button":"home"}')]);
  assert.deepEqual(await f.bridge.operate({ action: "close", sessionId: id }, f.owner), { closed: true });
  assert.deepEqual(f.requests.find(({ tag }) => tag === "device.close")?.input, {
    hostId: "registered-mac", deviceId: "ios-simulator", threadId: "tot-fixture-conversation",
    openedAt: "2026-12-02T20:00:00.000Z", shutdown: false,
  });
  await assert.rejects(f.bridge.operate({ action: "input", type: "home", sessionId: id }, f.owner), /no longer open/);
});

test("a disconnected device, replacement environment or closed agent session cannot drive its simulator", async () => {
  const f = harness();
  const id = sessionId(await f.bridge.operate(opener, f.owner));
  f.revoke();
  await assert.rejects(f.bridge.operate({ action: "input", type: "home", sessionId: id }, f.owner), /full control/);
  const other = harness();
  const first = sessionId(await other.bridge.operate(opener, other.owner));
  other.changeEnvironment();
  await assert.rejects(other.bridge.operate({ action: "input", type: "home", sessionId: first }, other.owner), /no longer open/);

  const agent = harness();
  agent.state.sessions.push({
    ...opener, threadId: "agent-thread", openedAt: "2026-12-01T12:00:00.000Z",
    platform: "ios", openedBy: "agent",
  });
  const borrowed = sessionId(await agent.bridge.operate(opener, agent.owner));
  await agent.bridge.operate({ action: "close", sessionId: borrowed }, agent.owner);
  assert.equal(agent.state.sessions[0]?.threadId, "agent-thread");
  assert.ok(!agent.requests.some(({ tag }) => tag === "device.open" || tag === "device.close"));
});
