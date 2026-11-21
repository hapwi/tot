import { spawn } from 'node:child_process';

const origin = 'http://127.0.0.1:4317';
async function read(path) {
  const response = await fetch(new URL(path, origin), { redirect: 'error' });
  if (!response.ok) throw new Error(`Host read failed (${response.status}).`);
  return response.json();
}
const state = await read('/api/state?messages=150');
const older = state.history?.cursor
  ? await read(`/api/messages?limit=100&before=${encodeURIComponent(state.history.cursor)}`)
  : { messages: [] };
const snapshot = { instanceId: state.instanceId, preferences: {}, messages: [...older.messages, ...state.messages], coordinator: { workerResults: state.coordinator?.workerResults ?? [] } };
const result = await new Promise((resolve, reject) => {
  const child = spawn('ssh', ['mac', 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh --completion-state'], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on('error', reject);
  child.on('close', resolve);
  child.stdin.end(JSON.stringify(snapshot));
});
if (result !== 0) process.exit(result ?? 1);
