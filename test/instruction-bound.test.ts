import test from 'node:test';
import assert from 'node:assert/strict';
import { providerInstructions } from '../src/provider/instructions.ts';

test('Tot Chat instructions with saved follow-through stay within the native session bound', () => {
  const settings = {
    'coordinator-backend': 'tot-t3',
    preferences: { customInstructions: 'Prefer Bun.', detailedReplies: true, progressUpdates: false, nickname: 'A rather long personal Tot nickname' },
    'ordered-work': { version: 9, items: [
      { id: 'first-task-with-a-long-id', title: 'Finish the web and PWA toast and banner corrections first', gate: 'continue', completion: 'outcome', request: 'x', finishCriteria: 'x' },
      { id: 'second-task-with-a-long-id', title: 'Ship the next Tot version after user testing passes', gate: 'check', completion: 'shipment', request: 'x', finishCriteria: 'x' },
    ] },
  };
  const store = { get: (key: string|number               , fallback = null) => settings[key] ?? fallback, all: () => [] };
  const { text } = providerInstructions(store);
  assert.match(text, /Ordered work v9/);
  assert.match(text, /Routine completed delivery is done/);
  assert.match(text, /Only authorized shipping performs final smoke checks/);
  assert.match(text, /Keep unknown targets Unreleased/);
  assert.doesNotMatch(text, /Do you want me to queue this for Claude/);
  assert.ok(Buffer.byteLength(text) <= 12000, `${Buffer.byteLength(text)} bytes`);
});
