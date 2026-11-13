import { spawn } from 'node:child_process';
import { pairingCommand } from '../../../src/pairing.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';

const directory = process.env.TOT_DATA_DIR ?? join(homedir(), '.local/share/tot');
const machine = await fetch('http://127.0.0.1:4317/api/machines').then(r => { if (!r.ok) throw new Error(`Host read failed: ${r.status}`); return r.json(); });
const origin = machine.host.endpoint;
if (!origin.startsWith('https://')) throw new Error('The existing host needs its approved HTTPS endpoint.');
const invitation = await pairingCommand(directory, { command: 'grant', origin, label: 'Tot iOS transport check', access: 'read' });
let record;
try {
  const response = await fetch(`${origin}/pairing/exchange`, {
    method: 'POST', redirect: 'error',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Tot-Instance': invitation.instanceId },
    body: JSON.stringify({ code: invitation.code, deviceLabel: 'Tot iOS temporary read verification' }),
  });
  if (!response.ok) throw new Error(`Pairing exchange failed (${response.status}).`);
  record = await response.json();
  if (record.instanceId !== invitation.instanceId || record.endpoint !== origin || record.origin !== origin)
    throw new Error('Pairing response identity mismatch.');
  const result = await new Promise((resolve, reject) => {
    const child = spawn('ssh', ['mac', 'cd ~/Developer/Tot-iOS-20261031 && Tests/run-protocol-checks.sh --live-host'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
    child.stdin.end(JSON.stringify(record));
  });
  process.stdout.write(result.output);
  if (result.code !== 0) throw new Error(`Mac live transport check failed (${result.code}).`);
} finally {
  if (record?.deviceId) {
    await pairingCommand(directory, { command: 'revoke', deviceId: record.deviceId });
    console.log('Temporary read verification grant revoked. No credentials written to disk.');
  }
}
