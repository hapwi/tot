import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import type { Store } from "../src/store.ts";

/** Drives a development Tot's conversation the way the composer does, without touching its state. */
export class DevTot {
  readonly db: DatabaseSync;
  readonly rpc: T3ChatClient;
  readonly threadId: string;
  readonly origin: string;
  private cookies: string[] = [];
  private client: { clientToken: string; environmentId: string } | null = null;

  constructor(directory = process.env.TOT_DATA_DIR, port = process.env.TOT_PORT) {
    if (!directory || !port) throw new Error("Set TOT_DATA_DIR and TOT_PORT for the dev Tot.");
    if (directory.replace(/\/$/, "").endsWith("/.local/share/tot"))
      throw new Error("Evals never run against the installed Tot.");
    this.origin = `http://127.0.0.1:${port}`;
    this.db = new DatabaseSync(join(directory, "tot.sqlite"), { readOnly: true });
    const get = (key: string, fallback: unknown = null) => {
      const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(key);
      return row ? JSON.parse(String(row.value)) : fallback;
    };
    // The client only reads its runtime and auth records; timing writes are dropped.
    const store = { get, set() {}, put() {}, delete() {} } as unknown as Store;
    this.rpc = new T3ChatClient(store);
    const current = get("chat-current-session") as string | null;
    const session = current && (get(`chat-session:${current}`) as { threadId?: string } | null);
    if (!session?.threadId) throw new Error("The dev Tot has no conversation yet.");
    this.threadId = session.threadId;
  }

  private async post(path: string, body: unknown) {
    const response = await fetch(`${this.origin}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tot-request": "1",
        origin: this.origin,
        ...(this.cookies.length ? { cookie: this.cookies.join("; ") } : {}),
      },
      body: JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!;
      const name = pair.split("=")[0];
      this.cookies = [...this.cookies.filter((item) => !item.startsWith(`${name}=`)), pair];
    }
    const value = await response.json();
    if (!response.ok) throw new Error(`${path}: ${value.error ?? response.status}`);
    return value;
  }

  /** Opens the conversation like the web client, so Tot tracks the messages this driver sends. */
  async connect() {
    // A freshly restored backend takes a while to accept its first browser session.
    let value;
    for (let attempt = 0; ; attempt++) {
      try {
        value = await this.post("/api/chat/bootstrap", { visible: true, nativePreview: false });
        break;
      } catch (error) {
        if (attempt >= 17) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    if (!value.native || !value.client?.clientToken) throw new Error("The dev Tot conversation is not ready.");
    this.client = { clientToken: value.client.clientToken, environmentId: value.environmentId };
  }

  async send(text: string) {
    if (!this.client) await this.connect();
    const projection = await this.projection();
    const active = projection.runs.find((run) =>
      ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
    );
    const messageId = randomUUID();
    await this.rpc.request(
      "orchestration.dispatchCommand",
      {
        type: "message.dispatch",
        commandId: randomUUID(),
        messageId,
        threadId: this.threadId,
        text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        modelSelection: projection.thread.modelSelection,
        ...(active && active.status !== "running" ? {} : { deliveryIntent: "auto" }),
        // Same rule as the web composer: steer a running run, queue behind one still starting.
        dispatchMode: active
          ? active.status === "running"
            ? { type: "steer_active", targetRunId: active.id }
            : { type: "queue_after_active" }
          : { type: "start_immediately" },
      } as never,
      { mutation: true },
    );
    const sentAt = Date.now();
    // Like the app's heartbeat: a client lapses 30 seconds after it last checked in, so a later
    // step in a scenario renews it before binding its message.
    const renewed = await this.post("/api/workbench/client", {
      clientToken: this.client!.clientToken,
      visible: true,
      nativePreview: false,
    });
    if (typeof renewed?.clientToken === "string") this.client!.clientToken = renewed.clientToken;
    await this.post("/api/chat/input-client", {
      id: messageId,
      environmentId: this.client!.environmentId,
      threadId: this.threadId,
      clientToken: this.client!.clientToken,
    });
    return sentAt;
  }

  /** Tot's private thread for worker results, if it has started. */
  backgroundThreadId() {
    const row = this.db.prepare("SELECT value FROM settings WHERE key='chat-background-session'").get();
    return row ? (JSON.parse(String(row.value)) as string) : null;
  }

  async projectLeads() {
    const prefix = "act-as-thread-project:";
    const rows = this.db.prepare(`
      SELECT binding.key, json_extract(project.value, '$.title') AS title
      FROM settings binding
      LEFT JOIN json_each((SELECT value FROM settings WHERE key='discovery'), '$.projects') project
        ON json_extract(project.value, '$.id') = json_extract(binding.value, '$')
      WHERE binding.key LIKE 'act-as-thread-project:tot-project-bot:%'
    `).all();
    return Promise.all(rows.map(async row => {
      const lane = String(row.key).slice(prefix.length);
      return { lane, title: row.title, ...await this.projection(lane) };
    }));
  }

  projection(threadId = this.threadId) {
    return this.rpc.request("orchestration.getThreadProjection", { threadId } as never) as Promise<{
      thread: { modelSelection: unknown };
      subagents?: { origin: string; status: string; childThreadId: string | null }[];
      runs: { id: string; status: string; createdAt?: string }[];
      messages: { id: string; role: string; text: string; createdAt: string }[];
      turnItems: Record<string, unknown>[];
    }>;
  }

  async state() {
    const response = await fetch(`${this.origin}/api/state`);
    if (!response.ok) throw new Error(`State read failed: ${response.status}`);
    return response.json();
  }

  close() {
    this.rpc.close();
    this.db.close();
  }
}
