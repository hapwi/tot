import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import {
  BrowserPasskeys,
  configurePasskeys,
  installPasskeyAccountSelection,
  passkeyStatus,
} from "../desktop/browser-passkeys.ts";
import { installPasskeyBridge } from "../desktop/browser-passkey-bridge.ts";
import { macPasskeyBackend } from "../desktop/browser-passkey-mac.ts";
import { authenticatorDataFromAttestation } from "../desktop/browser-passkey-attestation.ts";
import {
  macPasskeyConfiguration,
  macPasskeyEntitlements,
  BROWSER_PASSKEY_ENTITLEMENT,
} from "../scripts/mac-passkey-signing.ts";
import { createRequire } from "node:module";
import type { WebContents, BrowserWindow, Session, Dialog } from "electron";
import type { PasskeyBackend } from "../desktop/browser-passkey-backend.ts";

const require = createRequire(new URL("../desktop/package.json", import.meta.url));
const native = await import(require.resolve("electron-webauthn"));
const notAllowed = { success: false, error: "NotAllowedError" };
const assertion = {
  success: true,
  data: {
    credentialId: "AQ",
    clientDataJSON: "Ag",
    authenticatorData: "Aw",
    signature: "BA",
    userHandle: "",
    authenticatorAttachment: "platform",
    extensions: {},
  },
} as const;

function fixture(
  backend: PasskeyBackend = { create: async () => assertion, get: async () => assertion },
) {
  const handlers = new Map<string, Function>();
  const frame = { origin: "https://login.example.com", isDestroyed: (): boolean => false };
  const guest = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    isDestroyed: (): boolean => false,
    isFocused: (): boolean => true,
    ipc: { handle: (channel: string, fn: Function) => handlers.set(channel, fn) },
  });
  const host = {
    isDestroyed: (): boolean => false,
    isVisible: (): boolean => true,
    isFocused: (): boolean => true,
    getNativeWindowHandle: () => Buffer.alloc(8),
  };
  const manager = new BrowserPasskeys(backend);
  manager.attach(guest as unknown as WebContents, () => host as unknown as BrowserWindow);
  const call = (input: unknown = {}, event = { sender: guest, senderFrame: frame }) =>
    handlers.get("tot:passkey-get")!(event, input);
  return { guest, frame, host, call, manager };
}

test("only the focused top-level browser document may open a passkey prompt", async () => {
  let calls = 0;
  const f = fixture({
    create: async () => assertion,
    get: async (_options, context) => {
      calls++;
      assert.equal(context.origin, f.frame.origin);
      return assertion;
    },
  });
  assert.deepEqual(await f.call(), assertion);
  assert.deepEqual(await f.call({}, { sender: f.guest, senderFrame: { ...f.frame } }), notAllowed);
  f.guest.isFocused = () => false;
  assert.deepEqual(await f.call(), notAllowed);
  f.guest.isFocused = () => true;
  f.host.isVisible = () => false;
  assert.deepEqual(await f.call(), notAllowed);
  f.host.isVisible = () => true;
  for (const origin of [
    "http://example.com",
    "file:///tmp/site.html",
    "null",
    "http://sub.localhost",
  ]) {
    f.frame.origin = origin;
    assert.deepEqual(await f.call(), notAllowed);
  }
  assert.equal(calls, 1);
});

test("same-origin navigation invalidates results and concurrent prompts are refused", async () => {
  let finish!: (value: typeof assertion) => void;
  const f = fixture({
    create: async () => assertion,
    get: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const first = f.call();
  assert.deepEqual(await f.call(), notAllowed);
  f.guest.emit("did-start-navigation", {}, "https://login.example.com/next", false, true);
  finish(assertion);
  assert.deepEqual(await first, notAllowed);
  const next = f.call();
  finish(assertion);
  assert.deepEqual(await next, assertion);
});

test("closed tabs and native failures settle without returning credentials", async () => {
  const f = fixture({
    create: async () => assertion,
    get: async () => {
      f.guest.isDestroyed = () => true;
      return assertion;
    },
  });
  assert.deepEqual(await f.call(), notAllowed);
  const broken = fixture({
    create: async () => assertion,
    get: async () => {
      throw new Error("private OS details");
    },
  });
  assert.deepEqual(await broken.call(), notAllowed);
  assert.deepEqual(await broken.call(null), { success: false, error: "TypeError" });
});

test("only signed packaged Mac configurations enable provider support", async () => {
  const app = {
    isPackaged: false,
    configureWebAuthn: () => {
      throw new Error("not signed");
    },
  };
  assert.deepEqual(await configurePasskeys(app, "darwin", { browserPasskeys: true }), {});
  assert.deepEqual(
    await configurePasskeys({ ...app, isPackaged: true }, "linux", { browserPasskeys: true }),
    {},
  );
  assert.deepEqual(
    await configurePasskeys({ ...app, isPackaged: true }, "darwin", {
      touchIdKeychainAccessGroup: "TEAM.tot",
    }),
    {},
  );
  assert.equal(passkeyStatus("linux", { browserPasskeys: true }).status, "unavailable");
  assert.equal(passkeyStatus("darwin", { browserPasskeys: true }).status, "system");
});

test("account selection installs once and always resolves cancel or dialog failure", async () => {
  const session = new EventEmitter();
  let response = 1;
  let calls = 0;
  const dialog = {
    showMessageBox: async () => {
      calls++;
      if (response === -1) throw new Error("closed");
      return { response };
    },
  };
  const host = { isDestroyed: (): boolean => false, isFocused: (): boolean => true };
  const install = () =>
    installPasskeyAccountSelection(
      session as unknown as Session,
      dialog as unknown as Dialog,
      () => host as BrowserWindow,
    );
  install();
  install();
  assert.equal(session.listenerCount("select-webauthn-account"), 1);
  const choose = (accounts: { credentialId: string; name: string }[]) =>
    new Promise((resolve) =>
      session.emit(
        "select-webauthn-account",
        {},
        { frame: {}, relyingPartyId: "example.com", accounts },
        resolve,
      ),
    );
  const a = { credentialId: "AQ", name: "Alice" },
    b = { credentialId: "Ag", name: "Bob" };
  assert.equal(await choose([]), undefined);
  assert.equal(await choose([a]), "AQ");
  assert.equal(calls, 0);
  assert.equal(await choose([a, b]), "Ag");
  response = 2;
  assert.equal(await choose([a, b]), undefined);
  response = -1;
  assert.equal(await choose([a, b]), undefined);
});

function bridgeFixture(invoke: () => Promise<unknown> = async () => assertion) {
  const context = {
    ArrayBuffer,
    Uint8Array,
    DOMException,
    TypeError,
    AbortController,
    atob,
    btoa,
    window: { __totPasskeys: { invoke } },
  };
  // Serialization is how the sandboxed preload reaches the main world. No lexical dependencies.
  runInNewContext(
    `
    class CredentialsContainer { async get() { return "native"; } async create() { return "native"; } }
    class PublicKeyCredential {}
    class AuthenticatorAssertionResponse {}
    class AuthenticatorAttestationResponse {}
    globalThis.credentials = new CredentialsContainer();
    globalThis.PublicKeyCredential = PublicKeyCredential;
    (${installPasskeyBridge.toString()})();
  `,
    context,
  );
  return context as typeof context & {
    credentials: CredentialsContainer;
    PublicKeyCredential: typeof PublicKeyCredential;
  };
}

test("isolated bridge reconstructs real response buffers and JSON without leaking IPC", async () => {
  const f = bridgeFixture();
  const result = (await f.credentials.get({
    publicKey: { challenge: new Uint8Array([1]) },
  })) as PublicKeyCredential;
  assert.equal(result.id, "AQ");
  assert.deepEqual([...new Uint8Array(result.rawId)], [1]);
  assert.deepEqual(
    [...new Uint8Array((result.response as AuthenticatorAssertionResponse).signature)],
    [4],
  );
  assert.equal((result.response as AuthenticatorAssertionResponse).userHandle, null);
  assert.equal((result.toJSON() as AuthenticationResponseJSON).response.signature, "BA");
  assert.equal(await f.PublicKeyCredential.isConditionalMediationAvailable(), false);
});

test("silent, conditional and non-passkey requests stay native without opening a sheet", async () => {
  let calls = 0;
  const f = bridgeFixture(async () => {
    calls++;
    return assertion;
  });
  assert.equal(
    await f.credentials.get({
      publicKey: { challenge: new Uint8Array([1]) },
      mediation: "conditional",
    }),
    "native",
  );
  assert.equal(
    await f.credentials.get({
      publicKey: { challenge: new Uint8Array([1]) },
      mediation: "silent",
    }),
    "native",
  );
  assert.equal(await f.credentials.get(), "native");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f.credentials.get({ publicKey: { challenge: new Uint8Array([1]) }, signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
});

test("Mac adapter derives the RP from the committed origin and enforces security-key allow lists", async (t) => {
  native.__setPlatformForTesting("darwin");
  t.after(() => {
    native.__setPlatformForTesting(null);
    native.__setMacosLoaderForTesting(null);
  });
  native.__setMacosLoaderForTesting(async () => ({
    getCredential: async (
      options: PublicKeyCredentialRequestOptions,
      extra: { isPublicSuffix: (domain: string) => boolean },
    ) => {
      assert.equal(options.rpId, "login.example.com");
      assert.equal(extra.isPublicSuffix("github.io"), true);
      assert.equal(extra.isPublicSuffix("com"), true);
      assert.equal(extra.isPublicSuffix("example.com"), false);
      return assertion;
    },
  }));
  const context = { origin: "https://login.example.com", nativeWindowHandle: Buffer.alloc(8) };
  assert.deepEqual(
    await macPasskeyBackend.get(
      {
        challenge: new Uint8Array([1]),
        allowCredentials: [{ type: "public-key", id: new Uint8Array([2]) }],
      },
      context,
    ),
    notAllowed,
  );
  assert.deepEqual(
    await macPasskeyBackend.get(
      {
        challenge: new Uint8Array([1]),
        allowCredentials: [{ type: "public-key", id: new Uint8Array([1]) }],
      },
      context,
    ),
    assertion,
  );
});

test("attestation extracts binary authenticator data and rejects truncated CBOR", () => {
  const data = Buffer.concat([
    Buffer.from([0xa1, 0x68]),
    Buffer.from("authData"),
    Buffer.from([0x43, 1, 2, 3]),
  ]);
  assert.deepEqual([...authenticatorDataFromAttestation(data)!], [1, 2, 3]);
  assert.equal(authenticatorDataFromAttestation(data.subarray(0, -1)), undefined);
});

const profile = {
  TeamIdentifier: ["ABCDEFGHIJ"],
  ExpirationDate: "2030-01-01T00:00:00Z",
  Entitlements: {
    "com.apple.application-identifier": "ABCDEFGHIJ.com.hapwi.tot",
    "com.apple.developer.team-identifier": "ABCDEFGHIJ",
    "keychain-access-groups": ["ABCDEFGHIJ.*"],
    [BROWSER_PASSKEY_ENTITLEMENT]: true,
  },
};
test("packaging grants only profile-authorized capabilities to the exact Tot application", () => {
  const config = macPasskeyConfiguration(profile, "ABCDEFGHIJ", "com.hapwi.tot");
  assert.deepEqual(config, {
    browserPasskeys: true,
    touchIdKeychainAccessGroup: "ABCDEFGHIJ.com.hapwi.tot.webauthn",
  });
  const touchOnly = macPasskeyConfiguration(
    { ...profile, Entitlements: { ...profile.Entitlements, [BROWSER_PASSKEY_ENTITLEMENT]: false } },
    "ABCDEFGHIJ",
    "com.hapwi.tot",
  );
  assert.equal(touchOnly.browserPasskeys, false);
  assert.doesNotMatch(
    macPasskeyEntitlements("<dict></dict>", touchOnly, "ABCDEFGHIJ", "com.hapwi.tot"),
    /web-browser/,
  );
  assert.throws(() =>
    macPasskeyConfiguration(
      { ...profile, ExpirationDate: "2000-01-01" },
      "ABCDEFGHIJ",
      "com.hapwi.tot",
    ),
  );
  assert.throws(() => macPasskeyConfiguration(profile, "OTHER", "com.hapwi.tot"));
  assert.throws(() => macPasskeyConfiguration(profile, "ABCDEFGHIJ", "com.other.app"));
});

test("native deadline rejects the page without allowing overlapping native sheets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (value: typeof assertion) => void;
  const f = fixture({
    create: async () => assertion,
    get: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const pending = f.call({ timeout: 1 });
  t.mock.timers.tick(5002);
  assert.deepEqual(await pending, notAllowed);
  assert.deepEqual(await f.call(), notAllowed);
  finish(assertion);
  await Promise.resolve();
  const retry = f.call();
  finish(assertion);
  assert.deepEqual(await retry, assertion);
});

test("bridge maps native cancellation to NotAllowedError and rejects an in-flight abort", async () => {
  const cancelled = bridgeFixture(async () => notAllowed);
  await assert.rejects(
    cancelled.credentials.get({ publicKey: { challenge: new Uint8Array([1]) } }),
    { name: "NotAllowedError" },
  );
  let finish!: (value: typeof assertion) => void;
  const pending = bridgeFixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const request = pending.credentials.get({
    publicKey: { challenge: new Uint8Array([1]) },
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  finish(assertion);
});

test("Mac registration negotiates ES256 and uses the attestation's real authData", async (t) => {
  native.__setPlatformForTesting("darwin");
  t.after(() => {
    native.__setPlatformForTesting(null);
    native.__setMacosLoaderForTesting(null);
  });
  let calls = 0;
  const attestation = Buffer.concat([
    Buffer.from([0xa1, 0x68]),
    Buffer.from("authData"),
    Buffer.from([0x43, 1, 2, 3]),
  ]).toString("base64url");
  native.__setMacosLoaderForTesting(async () => ({
    createCredential: async (options: PublicKeyCredentialCreationOptions) => {
      calls++;
      assert.deepEqual(options.pubKeyCredParams, [{ type: "public-key", alg: -7 }]);
      return {
        success: true,
        data: {
          credentialId: "AQ",
          clientDataJSON: "Ag",
          attestationObject: attestation,
          authData: "incorrect",
          publicKey: "Aw",
          publicKeyAlgorithm: -7,
          authenticatorAttachment: "platform",
          transports: ["internal"],
          extensions: {},
        },
      };
    },
  }));
  const context = { origin: "https://example.com", nativeWindowHandle: Buffer.alloc(8) };
  const options = {
    challenge: new Uint8Array([1]),
    rp: { name: "Example" },
    user: { id: new Uint8Array([2]), name: "alice", displayName: "Alice" },
    pubKeyCredParams: [{ type: "public-key" as const, alg: -7 }],
  };
  const result = await macPasskeyBackend.create(options, context);
  assert.equal(result.success, true);
  if (result.success && "authData" in result.data) {
    assert.equal(result.data.authData, "AQID");
    assert.deepEqual(result.data.transports, []);
  } else assert.fail("Expected registration result");
  assert.deepEqual(
    await macPasskeyBackend.create(
      { ...options, pubKeyCredParams: [{ type: "public-key", alg: -257 }] },
      context,
    ),
    { success: false, error: "NotSupportedError" },
  );
  assert.equal(calls, 1);
  const bridge = bridgeFixture(async () => result);
  const credential = (await bridge.credentials.create({
    publicKey: options,
  })) as PublicKeyCredential;
  const response = credential.response as AuthenticatorAttestationResponse;
  assert.deepEqual([...new Uint8Array(response.getAuthenticatorData())], [1, 2, 3]);
  assert.equal(response.getPublicKeyAlgorithm(), -7);
  assert.equal(
    (credential.toJSON() as RegistrationResponseJSON).response.attestationObject,
    attestation,
  );
});
