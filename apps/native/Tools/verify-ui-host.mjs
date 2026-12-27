import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readMachines, invite, revoke } from './host-api.mjs';

const [device, label = 'standard'] = process.argv.slice(2);
const project = process.env.TOT_IOS_QA_PROJECT;
if (!project || !device || !/^[A-Za-z0-9 -]+$/.test(device) || !/^[a-z0-9-]{1,64}$/.test(label))
  throw new Error('Set TOT_IOS_QA_PROJECT to the Mac checkout’s apps/native path and pass an existing QA simulator UDID or exact name.');
const machine = await readMachines();
const invitation = await invite(machine.host.endpoint, `Tot iOS ${label.slice(0, 18)} ${randomUUID()}`, 'control');
const link = invitation.origin + '/#tot-pair=' + encodeURIComponent(JSON.stringify(invitation));
const input = {
  project, device, label, filter: process.env.TOT_UI_TEST_FILTER ?? '',
  configuration: process.env.TOT_TEST_CONFIGURATION ?? 'Debug',
  runnerEnv: {
    TEST_RUNNER_TOT_TEST_PAIRING_LINK: link,
    TEST_RUNNER_TOT_TEST_TAILSCALE_URL: machine.host.endpoint,
    TEST_RUNNER_TOT_TEST_TEXT_CATEGORY: process.env.TOT_TEST_TEXT_CATEGORY ?? 'UICTContentSizeCategoryL',
    TEST_RUNNER_TOT_TEST_RESET_CONNECTION: '1',
    TEST_RUNNER_TOT_TEST_SEND_PROBE: process.env.TOT_TEST_SEND_PROBE ?? '0',
    TEST_RUNNER_TOT_TEST_APPEARANCE: process.env.TOT_TEST_APPEARANCE ?? 'light',
    TEST_RUNNER_TOT_TEST_VISUAL_ONLY: process.env.TOT_TEST_VISUAL_ONLY ?? '0',
  },
};
const python = `import json,os,sys
v=json.loads(sys.stdin.readline())
runner=os.path.join(os.path.expanduser(v['project']),'Tools/simulator-qa.py')
cmd=['python3','-u',runner,'--device',v['device'],'--label',v['label'],'--configuration',v['configuration'],'--capture-probes','--cancel-on-stdin-close']
if v['filter']: cmd+=['--only-testing',v['filter']]
os.execvpe(cmd[0],cmd,dict(os.environ,**v['runnerEnv']))
`;
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
try {
  const result = await new Promise((resolve, reject) => {
    const child = spawn('ssh', ['mac', 'python3 -u -c ' + quote(python)], { stdio: ['pipe', 'inherit', 'inherit'] });
    const cancel = () => child.stdin.end();
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    child.on('error', reject);
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.on('close', code => {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      resolve(code ?? 1);
    });
    child.stdin.write(JSON.stringify(input) + '\n');
  });
  process.exitCode = result;
} finally {
  const after = await readMachines();
  const owned = after.devices.filter(device => device.label === invitation.label);
  // Pairing revocations share one device registry and are acknowledged in order.
  // react-doctor-disable-next-line react-doctor/async-await-in-loop
  for (const device of owned) await revoke(device.deviceId);
  console.log(`Revoked ${owned.length} temporary simulator pairing grant(s).`);
}
