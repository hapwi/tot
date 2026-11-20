import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:http2";
import type { Store } from "./store.ts";
import type { Pairing } from "./pairing.ts";
import { LiveActivities } from "./live-activities.ts";

export type NativePushEvent = {
  id: string;
  kind: string;
  environmentId: string;
  threadId: string;
  runId?: string;
  workId?: string;
  requestKey?: string;
  routineRunId?: string;
  routineId?: string;
};
const categories = ["replies", "projects", "routines", "attention"] as const;
function category(kind: string) {
  if (kind.startsWith("routine-")) return "routines";
  if (kind === "reply") return "replies";
  return kind === "completed" || kind === "failed" ? "projects" : "attention";
}

type Subscription = { device_id: string; token: string; created_at: number; focused_at: number };
export type PushConfiguration = {
  keyId: string;
  teamId: string;
  key: KeyObject;
  topic: string;
  environment: string;
};
const providerTokens = new WeakMap<PushConfiguration, { value: string; issuedAt: number }>();
/** APNs request headers that differ between alert and Live Activity pushes. */
export type APNsRequest = { pushType: "alert" | "liveactivity"; priority: 5 | 10; topic?: string };
export type NativePushSend = (
  token: string,
  payload: string,
  configuration: PushConfiguration,
  request?: APNsRequest,
) => Promise<number>;

/** APNs has its own transport; task identity, revocation and terminal evidence stay host-owned. */
export class NativePush {
  readonly configuration: PushConfiguration | null;
  readonly liveActivities: LiveActivities;
  private store: Store;
  private pairing: Pick<Pairing, "devices" | "active" | "instanceId">;
  private send: NativePushSend;
  private now: () => number;
  constructor(
    store: Store,
    pairing: Pick<Pairing, "devices" | "active" | "instanceId">,
    env = process.env,
    send: NativePushSend = sendAPNs,
    now = Date.now,
  ) {
    this.store = store;
    this.pairing = pairing;
    this.send = send;
    this.now = now;
    let configuration: PushConfiguration | null = null;
    try {
      if (env.TOT_APNS_CREDENTIALS_FILE) {
        const credentials = JSON.parse(readFileSync(env.TOT_APNS_CREDENTIALS_FILE, "utf8"));
        const key = createPrivateKey(credentials.privateKey);
        if (
          !/^[A-Z0-9]{10}$/.test(credentials.keyId) ||
          !/^[A-Z0-9]{10}$/.test(credentials.teamId) ||
          key.asymmetricKeyType !== "ec" ||
          key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
        )
          throw new Error("Invalid APNs signing configuration.");
        configuration = {
          keyId: credentials.keyId,
          teamId: credentials.teamId,
          key,
          topic: env.TOT_APNS_TOPIC ?? "dev.tot.native",
          environment: env.TOT_APNS_ENVIRONMENT ?? "development",
        };
        if (
          !["development", "production"].includes(configuration.environment) ||
          !/^[\w.-]{1,200}$/.test(configuration.topic)
        )
          throw new Error("Invalid APNs topic or environment.");
      }
    } catch {
      configuration = null;
    }
    this.configuration = configuration;
    this.liveActivities = new LiveActivities(store, pairing, () => this.configuration, send, now);
    store.db.exec(`CREATE TABLE IF NOT EXISTS native_push_subscriptions (
      device_id TEXT PRIMARY KEY, token TEXT NOT NULL, created_at INTEGER NOT NULL, focused_at INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS native_push_preferences (device_id TEXT PRIMARY KEY, categories TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_push_deliveries (
      event_id TEXT NOT NULL, device_id TEXT NOT NULL, state TEXT NOT NULL, status_code INTEGER,
      payload TEXT NOT NULL, attempted_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(event_id, device_id));`);
    store.db
      .prepare("UPDATE native_push_deliveries SET state='uncertain' WHERE state='sending'")
      .run();
  }

  subscriptions(): Subscription[] {
    const devices = this.pairing.devices();
    return (
      this.store.db.prepare("SELECT * FROM native_push_subscriptions").all() as Subscription[]
    ).filter((row) => {
      if (this.pairing.active(devices.find((device) => device.deviceId === row.device_id)))
        return true;
      this.store.db
        .prepare("DELETE FROM native_push_subscriptions WHERE device_id=?")
        .run(row.device_id);
      return false;
    });
  }

  private categories(deviceId?: string): string[] {
    const row =
      deviceId &&
      this.store
        .statement("SELECT categories FROM native_push_preferences WHERE device_id=?")
        .get(deviceId);
    return row ? JSON.parse(String(row.categories)) : [...categories];
  }

  status(deviceId?: string) {
    return {
      configured: this.configuration !== null,
      categories: this.categories(deviceId),
      environment: this.configuration?.environment ?? null,
      topic: this.configuration?.topic ?? null,
      subscribed: this.subscriptions().some((row) => row.device_id === deviceId),
      lastDelivery: deviceId
        ? (this.store.db
            .prepare(
              "SELECT state,status_code AS statusCode FROM native_push_deliveries WHERE device_id=? ORDER BY attempted_at DESC LIMIT 1",
            )
            .get(deviceId) ?? null)
        : null,
    };
  }

  register(
    deviceId: string | undefined,
    input: { token?: unknown; enabled?: unknown; focused?: unknown; categories?: unknown },
  ) {
    if (
      !deviceId ||
      !this.pairing.active(this.pairing.devices().find((device) => device.deviceId === deviceId))
    )
      throw new Error("Pair this device before enabling native notifications.");
    if (input.categories !== undefined) {
      if (
        !Array.isArray(input.categories) ||
        !input.categories.every((value) => categories.some((category) => category === value))
      )
        throw new Error("Choose valid notification categories.");
      const choices = categories.filter((category) =>
        (input.categories as unknown[]).includes(category),
      );
      this.store
        .statement(
          "INSERT INTO native_push_preferences VALUES (?,?) ON CONFLICT(device_id) DO UPDATE SET categories=excluded.categories",
        )
        .run(deviceId, JSON.stringify(choices));
      return this.status(deviceId);
    }
    if (input.enabled === false) {
      this.store.db
        .prepare("DELETE FROM native_push_subscriptions WHERE device_id=?")
        .run(deviceId);
      return this.status(deviceId);
    }
    if (!this.configuration) throw new Error("Apple push is not configured on this Tot host.");
    if (typeof input.token !== "string" || !/^[a-f0-9]{32,512}$/i.test(input.token))
      throw new Error("A valid Apple device token is required.");
    this.store.db
      .prepare(`INSERT INTO native_push_subscriptions VALUES (?,?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET token=excluded.token,
      created_at=CASE WHEN token=excluded.token THEN created_at ELSE excluded.created_at END,
      focused_at=excluded.focused_at`)
      .run(
        deviceId,
        input.token.toLowerCase(),
        this.now(),
        input.focused === true ? this.now() : 0,
      );
    return this.status(deviceId);
  }

  focus(deviceId: string | undefined, focused: boolean) {
    if (deviceId)
      this.store.db
        .prepare("UPDATE native_push_subscriptions SET focused_at=? WHERE device_id=?")
        .run(focused ? this.now() : 0, deviceId);
  }

  async event(event: NativePushEvent, body: string, title = "Tot") {
    if (!this.configuration) return;
    for (const row of this.subscriptions()) {
      if (!this.categories(row.device_id).includes(category(event.kind))) continue;
      const eventTime = this.store.db
        .prepare("SELECT observed_at FROM push_events WHERE id=?")
        .get(event.id)?.observed_at;
      if (typeof eventTime !== "number" || row.created_at > eventTime) continue;
      const state =
        row.focused_at > 0 && this.now() - row.focused_at < 45000 ? "focused" : "sending";
      const payload = JSON.stringify({
        aps: {
          alert: { title, body },
          sound: "default",
          "thread-id": `tot-${createHash("sha256")
            .update(event.routineId ?? event.environmentId + event.threadId)
            .digest("hex")
            .slice(0, 24)}`,
        },
        tot: {
          instanceId: this.pairing.instanceId,
          environmentId: event.environmentId,
          threadId: event.threadId,
          runId: event.runId,
          workId: event.workId,
          kind: event.kind,
          requestKey: event.requestKey,
          routineRunId: event.routineRunId,
          routineId: event.routineId,
        },
      });
      this.store.db
        .prepare(
          "INSERT OR IGNORE INTO native_push_deliveries (event_id,device_id,state,payload) VALUES (?,?,?,?)",
        )
        .run(event.id, row.device_id, state === "focused" ? "focused" : "queued", payload);
    }
    await this.drain();
  }

  async drain() {
    if (!this.configuration) return;
    const rows = this.store.db
      .prepare(
        "SELECT * FROM native_push_deliveries WHERE state IN ('queued','retry') AND attempts<5 ORDER BY attempted_at LIMIT 16",
      )
      .all();
    for (const row of rows) {
      if (
        this.now() - Number(row.attempted_at) <
        Math.min(300000, 10000 * 2 ** Number(row.attempts))
      )
        continue;
      const subscription = this.subscriptions().find((saved) => saved.device_id === row.device_id);
      const kind = (JSON.parse(String(row.payload)) as { tot: { kind: string } }).tot.kind;
      if (!subscription || !this.categories(subscription.device_id).includes(category(kind))) {
        this.store.db
          .prepare(
            "UPDATE native_push_deliveries SET state='revoked' WHERE event_id=? AND device_id=?",
          )
          .run(row.event_id, row.device_id);
        continue;
      }
      const claim = this.store.db
        .prepare(
          "UPDATE native_push_deliveries SET state='sending',attempted_at=?,attempts=attempts+1 WHERE event_id=? AND device_id=? AND state IN ('queued','retry')",
        )
        .run(this.now(), row.event_id, row.device_id);
      if (!claim.changes) continue;
      let code: number | null = null;
      try {
        // Persist each delivery result before attempting the next subscription; uncertain sends are retained.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        code = await this.send(subscription.token, String(row.payload), this.configuration);
      } catch {
        /* Uncertain sends are not blindly repeated. */
      }
      const state =
        code === 200
          ? "accepted"
          : code === 410
            ? "expired"
            : code === null
              ? "uncertain"
              : (code === 429 || code >= 500) && Number(row.attempts) < 4
                ? "retry"
                : "failed";
      this.store.db
        .prepare(
          "UPDATE native_push_deliveries SET state=?,status_code=? WHERE event_id=? AND device_id=?",
        )
        .run(state, code, row.event_id, row.device_id);
      if (code === 410)
        this.store.db
          .prepare("DELETE FROM native_push_subscriptions WHERE device_id=? AND token=?")
          .run(subscription.device_id, subscription.token);
    }
  }
}

export async function sendAPNs(
  token: string,
  payload: string,
  configuration: PushConfiguration,
  { pushType, priority, topic }: APNsRequest = { pushType: "alert", priority: 10 },
): Promise<number> {
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = `${encoded({ alg: "ES256", kid: configuration.keyId })}.${encoded({ iss: configuration.teamId, iat: Math.floor(Date.now() / 1000) })}`;
  let cached = providerTokens.get(configuration);
  if (!cached || Date.now() - cached.issuedAt >= 50 * 60_000) {
    cached = {
      value: `${content}.${sign("sha256", Buffer.from(content), { key: configuration.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`,
      issuedAt: Date.now(),
    };
    providerTokens.set(configuration, cached);
  }
  const jwt = cached.value;
  return new Promise((resolve, reject) => {
    const client = connect(
      configuration.environment === "production"
        ? "https://api.push.apple.com"
        : "https://api.sandbox.push.apple.com",
    );
    client.on("error", reject);
    client.setTimeout(10000, () => {
      client.destroy();
      reject(new Error("Apple push timed out."));
    });
    const request = client.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": topic ?? configuration.topic,
      "apns-push-type": pushType,
      "apns-priority": String(priority),
      "apns-expiration": String(Math.floor(Date.now() / 1000) + 3600),
    });
    let status = 0;
    request.on("response", (headers) => {
      status = Number(headers[":status"]);
    });
    request.on("data", () => {});
    request.on("end", () => {
      client.close();
      resolve(status);
    });
    request.on("error", (error) => {
      client.destroy();
      reject(error);
    });
    request.end(payload);
  });
}
