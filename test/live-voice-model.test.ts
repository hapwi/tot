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
    type?: string;
    audio?: { input?: { turn_detection?: { type: string }; transcription?: { model: string } } };
  };
};

test(
  "legacy selections use Realtime through the call ticket and settings changes leave the call open",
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

    const env = {
      TOT_OPENAI_VOICE_ENGINE: "gpt-live",
      TOT_OPENAI_VOICE_MODEL: "gpt-realtime-1.5",
      TOT_OPENAI_VOICE_TRANSCRIBE_MODEL: "fixture-transcription",
    };
    const settings = new VoiceSettings(store, env);
    assert.equal(new VoiceSettings(store, {}).status().effectiveLabel, "GPT-Realtime 2.1");
    assert.equal(new VoiceSettings(store, {
      TOT_OPENAI_VOICE_ENGINE: "gpt-live",
      TOT_OPENAI_VOICE_MODEL: "gpt-live-1.1",
    }).callConfig().model, "gpt-realtime-2.1");
    assert.throws(() => new VoiceSettings(store, {
      TOT_OPENAI_VOICE_MODEL: "gpt-5",
    }).callConfig(), /must name an OpenAI Realtime voice model/);
    assert.equal(settings.status().selection, null);
    assert.equal(settings.status().effectiveLabel, "Host-configured Realtime model");
    store.set("live-voice-model", "gpt-live-1.1");
    assert.deepEqual(new VoiceSettings(store, env).status(), {
      selection: "gpt-realtime-2.1",
      effectiveLabel: "GPT-Realtime 2.1",
      models: [{ id: "gpt-realtime-2.1", label: "GPT-Realtime 2.1" }],
    });
    assert.equal(store.get("live-voice-model"), "gpt-live-1.1", "reading settings does not rewrite the store");
    const chat: VoiceChat = {
      submit: async () => ({ id: "fixture" }),
      reply: () => null,
      subscribe: () => () => {},
    };
    const host = { readKey: () => "fixture-key", instanceId: "fixture-host" };
    const open = async (changeAfterTicket?: () => void) => {
      const config = settings.callConfig();
      const ticket = sockets.ticket((client, onClose) =>
        startVoiceCall(client, chat, config, host, {
          onClose,
          identity: { assistant: "Tot", caller: null },
        }),
      );
      changeAfterTicket?.();
      const handshake = new Promise<{ url: string; authorization?: string; setup: Setup; socket: WebSocket }>(
        (resolve) => {
          provider.once("connection", (socket, req) => {
            socket.once("message", (data) => {
              const setup = JSON.parse(String(data));
              resolve({ url: req.url!, authorization: req.headers.authorization, setup, socket });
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
      return { ...await handshake, client };
    };

    const realtime = await open(() => settings.save(null));
    assert.equal(realtime.url, "/v1/realtime?model=gpt-realtime-2.1");
    assert.equal(realtime.authorization, "Bearer fixture-key");
    assert.equal(realtime.setup.type, "session.update");
    assert.equal(realtime.setup.session.type, "realtime");
    assert.equal(realtime.setup.session.audio?.input?.turn_detection?.type, "semantic_vad");
    assert.equal(realtime.setup.session.audio?.input?.transcription?.model, "fixture-transcription");
    realtime.socket.send(JSON.stringify({ type: "session.updated" }));
    const next = await open();
    assert.equal(next.url, "/v1/realtime?model=gpt-realtime-1.5");
    assert.equal(next.authorization, realtime.authorization);
    assert.equal(next.setup.type, "session.update");
    const forwarded = once(realtime.socket, "message");
    realtime.client.send(Buffer.from([1, 2, 3, 4]));
    assert.deepEqual(JSON.parse(String((await forwarded)[0])), {
      type: "input_audio_buffer.append",
      audio: "AQIDBA==",
    });
  },
);
