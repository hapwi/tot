import assert from "node:assert/strict";
import test from "node:test";
import { BrowserSignInRequests } from "../src/chat/browser-sign-in.ts";

const card = {
  origin: "https://sign-in.example",
  title: "Calendar",
  kind: "password",
  username: true,
} as const;

test("private sign-in answers are one-use and never included in the card or result", async () => {
  const requests = new BrowserSignInRequests(() => {});
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const result = requests.ask("worker", card, async (values, assertAccess) => {
    assertAccess();
    assert.deepEqual(values, { username: "synthetic-user", secret: "synthetic-password" });
    await waiting;
    assertAccess();
    return true;
  });
  assert.throws(() => requests.ask("worker", card, async () => true), /already pending/);
  const [request] = requests.view();
  assert.deepEqual(request, { ...card, id: request.id });
  const answer = {
    id: request.id,
    action: "submit",
    username: "synthetic-user",
    secret: "synthetic-password",
  };
  await assert.rejects(
    requests.answer(answer, () => {
      throw new Error("revoked");
    }),
    /revoked/,
  );
  const submit = requests.answer(answer, () => {});
  await assert.rejects(
    requests.answer(answer, () => {}),
    /no longer available/,
  );
  finish();
  assert.deepEqual(await submit, { status: "submitted" });
  assert.equal(await result, "submitted");
  assert.deepEqual(requests.view(), []);
  await assert.rejects(
    requests.answer(answer, () => {}),
    /no longer available/,
  );
});

test("a rejected browser handoff returns a generic status and drops the answer", async () => {
  const requests = new BrowserSignInRequests(() => {});
  const result = requests.ask("worker", card, async () => {
    throw new Error("sensitive value");
  });
  const [request] = requests.view();
  assert.deepEqual(
    await requests.answer(
      {
        id: request.id,
        action: "submit",
        username: "synthetic-user",
        secret: "synthetic-password",
      },
      () => {},
    ),
    { status: "unavailable" },
  );
  assert.equal(await result, "unavailable");
  assert.deepEqual(requests.view(), []);
});

test("native sign-in asks for a private handoff without collecting credentials", async () => {
  const requests = new BrowserSignInRequests(() => {});
  const pending = requests.ask("worker", { ...card, username: false, handoff: true }, async (values, current) => {
    current();
    assert.equal(values.secret, "");
    return true;
  });
  assert.deepEqual(requests.view(), []);
  const [request] = requests.desktopCards();
  assert.equal(request.threadId, "worker");
  await assert.rejects(requests.answer({ id: request.id, action: "submit", secret: "test" }, () => {}));
  await requests.answer({ id: request.id, action: "open" }, () => {});
  assert.equal(await pending, "waitingForUser");
  assert.deepEqual(requests.desktopCards(), []);
});
