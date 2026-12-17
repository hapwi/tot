import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Store } from "./store.ts";
import { PAIRING_SCOPES } from "./pairing.ts";
import { isRecord } from "./shared/json.ts";
import { validateRemoteEndpoint } from "./shared/environments.ts";
import { readPairingLink } from "./desktop-support/pairing-link.ts";
import type {
  TotHostLink,
  TotHostLinkView,
  FleetRequest,
  HostAssignmentIntent,
  HostAssignmentReservation,
} from "./shared/host-links.ts";
import { fleetChangesState } from "./shared/host-links.ts";
import type { FleetWatchEvent } from "./shared/host-links.ts";
import {
  readHostWatch,
  WatchSnapshotBuffer,
  type FleetWatchSnapshot,
} from "./host-watch-stream.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const control = (record: TotHostLink) =>
  PAIRING_SCOPES.every((scope) => record.scopes.includes(scope));
async function responseJson(response: Response) {
  if (response.status === 404) {
    await response.body?.cancel();
    throw new Error(
      "Update Tot on the other host to a version with host links, then create a new invitation.",
    );
  }
  if (!response.body) throw new Error("The Tot host returned an empty response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = "",
    size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) {
        bytes += decoder.decode();
        break;
      }
      size += part.value.byteLength;
      if (size > 1_000_000) throw new Error("The Tot host response exceeded its supported bound.");
      bytes += decoder.decode(part.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  let result: unknown;
  try {
    result = JSON.parse(bytes);
  } catch {
    throw new Error("The Tot host returned an invalid response.");
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status))
      throw new Error(
        "This Tot host grant expired, was revoked or lacks access. Pair the host again in Settings → Host & devices.",
      );
    const detail =
      isRecord(result) && typeof result.error === "string"
        ? result.error
            .split(/[\r\n]/)[0]!
            .replace(/Bearer\s+\S+|\bsk-[A-Za-z0-9_-]+|[A-Za-z0-9_-]{43,}/g, "[redacted]")
            .slice(0, 400)
        : "The linked Tot host could not complete that request.";
    throw new Error(`Tot host: ${detail}`);
  }
  if (!isRecord(result)) throw new Error("The Tot host returned an invalid response.");
  return result;
}

/** Server-owned pairing; browser machine credentials are never copied into the host. */
export class TotHostLinks {
  readonly store: Store;
  readonly origin: () => string;
  readonly fetch: typeof fetch;
  private connecting = false;
  constructor(store: Store, origin: () => string, fetchImpl = fetch) {
    this.store = store;
    this.origin = origin;
    this.fetch = fetchImpl;
  }
  records() {
    return this.store.get("tot-host-links", []);
  }
  view(): { origin: string; hosts: TotHostLinkView[] } {
    return {
      origin: this.origin(),
      hosts: this.records().map(
        ({ accessToken: _token, deviceId: _device, origin, scopes, ...record }) => ({
          ...record,
          control: PAIRING_SCOPES.every((scope) => scopes.includes(scope)),
          available:
            origin === this.origin() &&
            (record.expiresAt === null || record.expiresAt > Date.now()),
        }),
      ),
    };
  }
  require(id: string) {
    const record = this.records().find((record) => record.id === id);
    if (
      !record ||
      record.origin !== this.origin() ||
      (record.expiresAt !== null && record.expiresAt <= Date.now())
    )
      throw new Error(
        "This Tot host link is unavailable or expired. Pair it again in Settings → Host & devices.",
      );
    return record;
  }
  headers(record: TotHostLink) {
    return {
      Authorization: `Bearer ${record.accessToken}`,
      Origin: record.origin,
      "X-Tot-Instance": record.instanceId,
      "Content-Type": "application/json",
    };
  }
  private assertCurrent(record: TotHostLink) {
    if (hash(this.require(record.id)) !== hash(record))
      throw new Error("The Tot host grant changed during the request.");
  }
  async connect(link: unknown, assertCurrent = () => {}) {
    if (this.connecting) throw new Error("A Tot host pairing is already in progress.");
    if (typeof link !== "string")
      throw new Error("Paste the pairing link from the other Tot host.");
    let invitation: ReturnType<typeof readPairingLink>;
    try {
      invitation = readPairingLink(link);
    } catch {
      throw new Error(
        "This Tot pairing link is invalid or expired. Create a new invitation on the other host.",
      );
    }
    if (
      typeof invitation.label !== "string" ||
      !invitation.label.trim() ||
      invitation.label.length > 64
    )
      throw new Error("Create a new Tot host invitation with a host name of 1–64 characters.");
    const endpoint = validateRemoteEndpoint(invitation.endpoint);
    if (
      endpoint !== new URL(invitation.endpoint).origin ||
      new URL(invitation.endpoint).pathname !== "/" ||
      invitation.origin !== this.origin()
    )
      throw new Error(
        "Create the invitation on the other Tot host for this host's exact address shown in Settings → Host & devices.",
      );
    if (
      invitation.instanceId === this.store.get("pairing:instanceId") ||
      endpoint === this.origin()
    )
      throw new Error("This is the current Tot host. Choose a different host.");
    if (
      this.records().some(
        (record) => record.instanceId === invitation.instanceId || record.endpoint === endpoint,
      )
    )
      throw new Error("That Tot host is already linked. Remove its old link before pairing again.");
    if (this.records().length >= 8) throw new Error("Tot supports up to eight linked hosts.");
    this.connecting = true;
    let pairedRecord: TotHostLink | undefined;
    try {
      const paired = await this.fetch(`${endpoint}/pairing/exchange`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Origin: invitation.origin,
          "Content-Type": "application/json",
          "X-Tot-Instance": invitation.instanceId,
        },
        body: JSON.stringify({
          code: invitation.code,
          deviceLabel: `Tot host ${new URL(this.origin()).hostname}`.slice(0, 64),
        }),
      });
      const result = await responseJson(paired);
      if (
        result.instanceId !== invitation.instanceId ||
        result.endpoint !== endpoint ||
        result.origin !== invitation.origin ||
        typeof result.accessToken !== "string" ||
        !/^[\w-]{43}$/.test(result.accessToken) ||
        typeof result.deviceId !== "string" ||
        !result.deviceId ||
        !Array.isArray(result.scopes) ||
        !result.scopes.every((scope) => typeof scope === "string") ||
        !result.scopes.includes("read") ||
        (result.expiresAt !== null &&
          (typeof result.expiresAt !== "number" || result.expiresAt <= Date.now()))
      )
        throw new Error("The paired Tot host did not match the invitation. No link was saved.");
      const record: TotHostLink = {
        id: randomUUID(),
        endpoint,
        origin: invitation.origin,
        instanceId: invitation.instanceId,
        environmentId: "",
        label: invitation.label.slice(0, 64),
        deviceId: result.deviceId,
        accessToken: result.accessToken,
        scopes: result.scopes as string[],
        expiresAt: result.expiresAt as number | null,
      };
      pairedRecord = record;
      // Identity is verified with the new grant, not a public claim that an endpoint is Tot.
      const response = await this.fetch(`${endpoint}/api/fleet`, {
        headers: this.headers(record),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      const descriptor = await responseJson(response);
      if (
        response.headers.get("x-tot-instance") !== record.instanceId ||
        descriptor.product !== "Tot" ||
        descriptor.protocol !== "tot-fleet-v1" ||
        typeof descriptor.environmentId !== "string" ||
        !descriptor.environmentId ||
        descriptor.environmentId.length > 200 ||
        descriptor.environmentId === this.store.get("chat-t3-runtime")?.environmentId
      )
        throw new Error(
          "The paired endpoint is not a distinct compatible Tot host. No link was saved.",
        );
      record.environmentId = descriptor.environmentId;
      assertCurrent();
      if (record.origin !== this.origin())
        throw new Error(
          "This host's address changed during pairing. Pair again using its new address.",
        );
      this.store.set("tot-host-links", [...this.records(), record]);
      return this.view();
    } catch (error) {
      if (pairedRecord && !this.records().some((record) => record.id === pairedRecord!.id)) {
        const revoked = await this.fetch(`${endpoint}/pairing/revoke`, {
          method: "POST",
          headers: this.headers(pairedRecord),
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        }).then(
          (response) => response.ok || response.status === 401,
          () => false,
        );
        if (!revoked)
          throw new Error(
            "Tot host pairing did not finish, and the peer could not confirm revocation. Remove this host's unused grant in that computer's Host & devices settings before retrying.",
          );
      }
      throw error;
    } finally {
      this.connecting = false;
    }
  }
  /** Read or update only the selected peer's own hosting app, never its linked hosts. */
  async hostUpdate(id: string, install?: {
    instanceId: string; version: string;
    action?: "prepare" | "commit" | "cancel"; requestId?: string; snapshot?: unknown;
  }): Promise<Record<string, unknown> & { backendVersion: string }> {
    const record = this.require(id);
    if (install && (!control(record) || install.instanceId !== record.instanceId))
      throw new Error("Recheck this computer and its update permissions.");
    let response: Response;
    try {
      const path = install?.action ? "/api/host-app-update-stage" : "/api/host-app-update";
      response = await this.fetch(`${record.endpoint}${path}`, {
        method: install ? "POST" : "GET",
        headers: this.headers(record),
        redirect: "error",
        signal: AbortSignal.timeout(install ? 20000 : 7000),
        ...(install && { body: JSON.stringify(install) }),
      });
      if ([502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        throw new TypeError("The linked computer is reconnecting.");
      }
    } catch (error) {
      if (!install || install.action) throw error;
      // The peer can restart before its response reaches us. Read its persisted
      // request from the same grant before reporting an ambiguous failure.
      for (const wait of [0, 500, 1500, 3000]) {
        if (wait) await delay(wait);
        this.assertCurrent(record);
        let state;
        try {
          state = await this.hostUpdate(id);
        } catch (readError) {
          if (readError instanceof TypeError || (readError instanceof Error && readError.name === "TimeoutError")) continue;
          throw readError;
        }
        this.assertCurrent(record);
        const request = state.request;
        if (isRecord(request) && request.version === install.version &&
            (isRecord(install.snapshot)
              ? request.sourceCommit === install.snapshot.sourceCommit && request.snapshotSequence === install.snapshot.sequence
              : !request.sourceCommit && request.snapshotSequence === undefined))
          return state;
        break;
      }
      throw error;
    }
    if (response.headers.get("x-tot-instance") !== record.instanceId) {
      await response.body?.cancel();
      throw new Error("Could not verify the linked computer.");
    }
    if (install?.action && response.status === 404) {
      await response.body?.cancel();
      throw new Error("This linked computer needs a compatible Tot update before it can prepare files.");
    }
    const result = await responseJson(response);
    this.assertCurrent(record);
    if (result.instanceId !== record.instanceId || typeof result.backendVersion !== "string")
      throw new Error("Recheck the linked computer’s identity.");
    return { ...result, backendVersion: result.backendVersion };
  }
  async call(id: string, request: FleetRequest, assertCurrent = () => {}) {
    const record = this.require(id);
    if (fleetChangesState(request.operation) && !control(record))
      throw new Error("This Tot host grant is read-only. Pair with control access to change it.");
    if (request.environmentId !== undefined && request.environmentId !== record.environmentId)
      throw new Error(
        "The requested environment does not belong to this linked Tot host. No local fallback was used.",
      );
    assertCurrent();
    const response = await this.fetch(`${record.endpoint}/api/fleet`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: this.headers(record),
      body: JSON.stringify({ ...request, environmentId: record.environmentId }),
    }).catch(() => {
      throw new Error(
        fleetChangesState(request.operation)
          ? "The Tot host connection was interrupted. Keep this exact clientRequestId to reconcile whether the change was accepted. Check Tailscale and that Tot is running on the peer."
          : "The Tot host could not be reached. Check Tailscale and that Tot is running on the peer.",
      );
    });
    if (response.headers.get("x-tot-instance") !== record.instanceId) {
      await response.body?.cancel();
      throw new Error("The Tot host identity changed. No other host was used.");
    }
    const result = await responseJson(response);
    this.assertCurrent(record);
    assertCurrent();
    if (
      response.headers.get("x-tot-instance") !== record.instanceId ||
      result.environmentId !== record.environmentId
    )
      throw new Error(
        "The Tot host identity changed. Its response was not accepted; no other host was used.",
      );
    return result;
  }
  /** Called by canonical task routing, never advertised as an independent model tool. */
  async reserveAssignment(
    id: string,
    clientRequestId: string,
    assignment: HostAssignmentIntent,
    assertCurrent: () => void,
  ) {
    const record = this.require(id);
    const expected = structuredClone(assignment);
    const result = await this.call(
      id,
      { operation: "reserve_assignment", clientRequestId, assignment: expected },
      assertCurrent,
    );
    const saved = result.reservation;
    const source = isRecord(saved) && isRecord(saved.source) ? saved.source : null;
    const sourceKeys = [
      "hostId",
      "environmentId",
      "sessionId",
      "epoch",
      "workId",
      "runId",
    ] as const;
    if (
      result.execution !== false ||
      !isRecord(saved) ||
      !source ||
      typeof saved.id !== "string" ||
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(saved.id) ||
      saved.threadId !== `tot-worker:${saved.id}` ||
      saved.environmentId !== record.environmentId ||
      saved.state !== "reserved" ||
      saved.taskId !== expected.taskId ||
      saved.taskRevision !== expected.taskRevision ||
      saved.scopeBasis !== expected.scopeBasis ||
      saved.projectId !== expected.projectId ||
      sourceKeys.some((key) => source[key] !== expected.source[key]) ||
      !Number.isSafeInteger(saved.createdAt) ||
      !Number.isSafeInteger(saved.expiresAt) ||
      Number(saved.expiresAt) <= Date.now() ||
      Number(saved.expiresAt) <= Number(saved.createdAt) ||
      Number(saved.expiresAt) - Number(saved.createdAt) > 24 * 60 * 60 * 1000
    )
      throw new Error(
        "The peer assignment reservation changed identity or expired. No launch was requested.",
      );
    this.assertCurrent(record);
    assertCurrent();
    return {
      ...expected,
      id: saved.id,
      threadId: saved.threadId,
      environmentId: record.environmentId,
      state: "reserved",
      createdAt: saved.createdAt as number,
      expiresAt: saved.expiresAt as number,
    } as HostAssignmentReservation;
  }
  async remove(id: string) {
    const record = this.records().find((record) => record.id === id);
    if (!record) throw new Error("Unknown Tot host link.");
    const response = await this.fetch(`${record.endpoint}/pairing/revoke`, {
      method: "POST",
      redirect: "error",
      headers: this.headers(record),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok && response.status !== 401)
      throw new Error(
        "The other Tot host did not confirm revocation. Revoke this host from its Host & devices settings before removing the link.",
      );
    this.store.set(
      "tot-host-links",
      this.records().filter((saved) => saved.id !== id),
    );
    return this.view();
  }
  subscribe(
    id: string,
    afterSequence: number | undefined,
    onItem: (event: FleetWatchEvent) => void,
    onEnd: (reason: string) => void,
    assertCurrent = () => {},
  ) {
    const record = this.require(id);
    const url = new URL("/api/fleet/events", record.endpoint);
    url.searchParams.set("environmentId", record.environmentId);
    if (afterSequence !== undefined) url.searchParams.set("afterSequence", String(afterSequence));
    const current = () => {
      this.assertCurrent(record);
      assertCurrent();
    };
    return readHostWatch(
      async (signal) => {
        current();
        const response = await this.fetch(url, {
          headers: this.headers(record),
          signal,
          redirect: "error",
        }).catch((error) => {
          if (signal.aborted) throw error;
          throw new Error(
            "The Tot host watch could not connect. Check Tailscale and that Tot is running on the peer.",
          );
        });
        if (response.headers.get("x-tot-instance") !== record.instanceId) {
          await response.body?.cancel();
          throw new Error("The Tot host watch identity changed. No other host was used.");
        }
        current();
        return response;
      },
      record.environmentId,
      current,
      onItem,
      onEnd,
    );
  }
  watchSnapshot(id: string, assertCurrent = () => {}): Promise<FleetWatchSnapshot> {
    return new Promise((resolve, reject) => {
      const buffer = new WatchSnapshotBuffer();
      let subscription: { close(): void } | undefined;
      const timer = setTimeout(() => {
        subscription?.close();
        reject(
          new Error(
            "The Tot host did not finish its watch snapshot. Check its connection and try again.",
          ),
        );
      }, 15000);
      try {
        subscription = this.subscribe(
          id,
          undefined,
          (event) => {
            const snapshot = buffer.accept(event);
            if (!snapshot) return;
            clearTimeout(timer);
            subscription?.close();
            resolve(snapshot);
          },
          (reason) => {
            clearTimeout(timer);
            reject(new Error(reason));
          },
          assertCurrent,
        );
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  }
}
