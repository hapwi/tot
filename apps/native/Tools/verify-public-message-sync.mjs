import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../../src/store.ts';
import { T3ChatCoordinator } from '../../../src/chat/coordinator.ts';
import { StateProjector } from '../../../src/state-feed.ts';

const response = await fetch('http://127.0.0.1:4317/api/state?messages=150', { redirect: 'error' });
if (!response.ok) throw new Error(`Host state failed: ${response.status}`);
assert.equal(response.status, 200);
const state = await response.json();
const session = state.coordinator.session;
assert.equal(session.threadId, `tot-chat:${session.id}`);
const database = new DatabaseSync(process.env.TOT_CANONICAL_DB ?? join(homedir(), '.local/share/tot/chat/backend-data/userdata/statev2.sqlite'), { readOnly: true });
const facts = database.prepare("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id=? AND role='assistant' AND run_id IS NULL AND created_at>=? ORDER BY created_at,message_id")
  .all(session.threadId, state.messages[0].created_at)
  .map(row => JSON.parse(row.payload_json));
database.close();
const directory = mkdtempSync(join(tmpdir(), 'tot-public-facts-'));
const store = new Store(directory);
try {
  const mirror = { store };
  for (let pass = 0; pass < 2; pass++) {
    for (const message of facts) T3ChatCoordinator.prototype.mirrorFact.call(mirror, message, session);
  }
  const projector = new StateProjector({ store });
  const page = projector.messages(500);
  assert.equal(page.messages.length, facts.length);
  const messagesById = new Map([...page.messages].reverse().map(row => [row.id, row]));
  for (const fact of facts) {
    const message = messagesById.get(`tot-chat-message:${session.environmentId}:${fact.id}`);
    assert.equal(message?.text, fact.text);
    assert.equal(message?.created_at, fact.createdAt);
  }
  assert.equal(store.all('work').length, 0);
  const persona = facts.filter(message => message.text.startsWith('[[act-as:fantasy]]'));
  assert(persona.length > 0, 'The exact existing Fantasy Manager replies must be present');
  console.log(JSON.stringify({
    result: 'passed', instanceId: state.instanceId, threadId: session.threadId,
    publicFacts: facts.length, fantasyReplies: persona.length,
    latestFantasy: { id: persona.at(-1).id, createdAt: persona.at(-1).createdAt, length: persona.at(-1).text.length },
    duplicateRows: page.messages.length - new Set(page.messages.map(message => message.id)).size,
    executionWorkCreated: store.all('work').length,
    liveHostChanged: false,
  }, null, 2));
} finally {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
