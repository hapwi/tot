import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { Store } from "../src/store.ts";
import {
  VOICE_PROTOCOL,
  VOICE_SOCKET_PATH,
  VoiceSockets,
  type VoiceChat,
} from "../src/voice/live-voice.ts";
import { startVoiceCall } from "../src/voice/session.ts";
import { VoiceSettings } from "../src/voice/settings.ts";

type Setup = {
  type: string;
  session: {
    model?: string;
    type?: string;
    audio?: { input?: { turn_detection?: { type: string } } };
  };
};

test(
  "saved voice models reach their own protocol through a Tot call ticket",
  { timeout: 5000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "tot-voice-model-"));
    const store = new Store(directory);
    const provider = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    const server = http.createServer();
    const sockets = new VoiceSockets();
    const clients = new Set<WebSocket>();
    t.after(() => {
      for (const client of clients) client.terminate();
      sockets.closeAll("Fixture finished");
      for (const socket of provider.clients) socket.terminate();
      provider.close();
      server.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    });
    server.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
    server.listen(0, "127.0.0.1");
    await Promise.all([once(server, "listening"), once(provider, "listening")]);
    const port = (provider.address() as AddressInfo).port;
    t.mock.method(https, "request", (options: https.RequestOptions) => {
      assert.equal(options.host, "api.openai.com");
      return http.request({
        ...options,
        protocol: "http:",
        host: "127.0.0.1",
        hostname: "127.0.0.1",
        port,
        agent: false,
        createConnection: undefined,
      });
    });

    const settings = new VoiceSettings(store, {});
    assert.equal(settings.status().selection, null);
    assert.equal(settings.status().effectiveLabel, "GPT-Live 1.1");
    const chat: VoiceChat = {
      submit: async () => ({ id: "fixture" }),
      reply: () => null,
      subscribe: () => () => {},
    };
    const host = { key: "fixture-key", readKey: () => "fixture-key", instanceId: "fixture-host" };
    const open = async (changeAfterTicket?: () => void) => {
      const config = new VoiceSettings(store, {}).callConfig();
      const ticket = sockets.ticket((client, onClose) =>
        startVoiceCall(client, chat, config, host, {
          onClose,
          identity: { assistant: "Tot", caller: null },
        }),
      );
      changeAfterTicket?.();
      const handshake = new Promise<{ url: string; authorization?: string; setup: Setup }>(
        (resolve) => {
          provider.once("connection", (socket, req) => {
            socket.on("message", (data) => {
              const setup = JSON.parse(String(data));
              if (setup.type === "session.start" || setup.type === "session.update") {
                resolve({ url: req.url!, authorization: req.headers.authorization, setup });
              } else if (setup.type === "session.close") {
                socket.send(JSON.stringify({ type: "session.closed", session: {} }));
              }
            });
          });
        },
      );
      const client = new WebSocket(
        `ws://127.0.0.1:${(server.address() as AddressInfo).port}${VOICE_SOCKET_PATH}`,
        [VOICE_PROTOCOL, `ticket.${ticket}`],
      );
      clients.add(client);
      await once(client, "open");
      const actual = await handshake;
      client.close();
      return actual;
    };

    settings.save("gpt-live-1.1");
    const live = await open(() => settings.save("gpt-realtime-2.1"));
    assert.equal(live.url, "/v1/live/sessions");
    assert.equal(live.authorization, "Bearer fixture-key");
    assert.equal(live.setup.type, "session.start");
    assert.equal(live.setup.session.model, "gpt-live-1.1");

    const realtime = await open();
    assert.equal(realtime.url, "/v1/realtime?model=gpt-realtime-2.1");
    assert.equal(realtime.authorization, live.authorization);
    assert.equal(realtime.setup.type, "session.update");
    assert.equal(realtime.setup.session.type, "realtime");
    assert.equal(realtime.setup.session.audio?.input?.turn_detection?.type, "semantic_vad");
  },
);
