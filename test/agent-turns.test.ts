import test from 'node:test';
import assert from 'node:assert/strict';
import { agentTurns } from '../web/src/lib/agent-turns.ts';

test('T3-style turn folds keep one work section, source messages, final replies and truthful historical status', () => {
  const item = (id: string        , type: string        , extra = {}) => ({ itemId: id, position: Number(id), type, runId: 'a', text: id, status: 'completed', ...extra });
  const input = [item('0', 'user_message', { createdBy: 'agent', creationSource: 'mcp' }), item('1', 'command_execution', { status: 'running' }), item('2', 'assistant_message'), item('3', 'dynamic_tool', { status: 'failed' }), item('4', 'assistant_message'), item('5', 'user_message', { createdBy: 'user' }), item('6', 'dynamic_tool', { status: 'running' })];
  const rows = agentTurns(input, [], [{ runId: 'a', status: 'running' }], 'a');
  assert.deepEqual(rows.map(row => row.kind), ['message', 'turn', 'message', 'message', 'turn']);
  assert.equal(rows[1].items.length, 3);
  assert.equal(rows[1].items[0].status, 'completed');
  assert.equal(rows[1].failed, true);
  assert.equal(rows[1].active, false);
  assert.equal(rows[2].item.itemId, '4');
  assert.equal(rows[4].active, true);
  const stopped = agentTurns(input, [], [{ runId: 'a', status: 'interrupted' }], null);
  assert.equal(stopped.at(-1).items[0].status, 'interrupted');
  assert.equal(stopped.at(-1).label, 'Stopped');
  assert.equal(input[1].status, 'running', 'source records remain unchanged');
});
