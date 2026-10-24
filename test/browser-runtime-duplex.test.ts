import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import type { WebSocket } from "ws";
import { BrowserSockets } from "../src/browser-sockets.ts";

test(
  "backend browser pipes use one authenticated duplex connection instead of command HTTP posts",
  { timeout: 10000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "tot-runtime-duplex-"));
    const secret = "isolated-browser-transport-fixture";
    const secretFile = join(directory, "secret");
    writeFileSync(secretFile, secret, { mode: 0o600 });
    const backend = join(directory, "backend.mjs");
    writeFileSync(
      backend,
      `
    import fs from 'node:fs';
    import readline from 'node:readline';
    const commands=fs.createWriteStream(null,{fd:4});
    fs.createReadStream(null,{fd:5}).resume();
    let replies=0;
    readline.createInterface({input:fs.createReadStream(null,{fd:3})}).on('line', line=>{
      const value=JSON.parse(line);
      if(value.type==='attached')for(let id=0;id<500;id++)commands.write(JSON.stringify({type:'cdp',threadId:'thread',tabId:'tab',message:JSON.stringify({id,method:'Fixture.command'})})+'\\n');
      if(value.type==='cdp'&&++replies===500)console.log('fixture-complete');
    });
  `,
    );
    const sockets = new BrowserSockets();
    const peers = new Set<WebSocket>();
    let posts = 0;
    const received: number[] = [];
    const expected = `Bearer ${createHmac("sha256", secret).update("tot-desktop-browser-v1").digest("hex")}`;
    const server = createServer(async (req, res) => {
      posts++;
      assert.equal(req.headers.authorization, expected);
      let input = "";
      for await (const chunk of req) input += chunk;
      assert.deepEqual(JSON.parse(input), { action: "socket" });
      const ticket = sockets.ticket("/chat/browser-runtime/socket", (peer) => {
        peers.add(peer);
        peer.send(JSON.stringify({ type: "ready" }));
        peer.send(JSON.stringify({ type: "attached", threadId: "thread", tabId: "tab" }));
        peer.on("message", (data) => {
          const command = JSON.parse(data.toString());
          received.push(JSON.parse(command.message).id);
          peer.send(
            JSON.stringify({
              type: "cdp",
              threadId: "thread",
              tabId: "tab",
              message: JSON.stringify({ id: received.at(-1), result: {} }),
            }),
          );
        });
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ticket }));
    });
    server.on("upgrade", (req, socket, head) => sockets.upgrade(req, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const child = spawn(process.execPath, ["src/chat/browser-runtime.ts", backend, "serve"], {
      env: {
        ...process.env,
        TOT_CHAT_GATEWAY_SECRET_FILE: secretFile,
        TOT_CHAT_GATEWAY_URL: `http://127.0.0.1:${address.port}/chat/mcp`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      child.kill("SIGTERM");
      await exited;
      for (const peer of peers) peer.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    let output = "";
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("fixture-complete")) resolve();
      });
      child.once("exit", () => reject(new Error(`Bridge exited early: ${errors.slice(0, 300)}`)));
    });
    assert.equal(posts, 1, "HTTP is used only for the initial authenticated upgrade ticket");
    assert.deepEqual(
      received,
      Array.from({ length: 500 }, (_, id) => id),
    );
    t.diagnostic("500 ordered backend commands, one ticket POST, zero per-command HTTP posts.");
  },
);
