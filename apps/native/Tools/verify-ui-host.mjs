import { spawn } from 'node:child_process';
import { pairingCommand } from '../../../src/pairing.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';

const device = process.argv[2] ?? 'Tot Standard Review';
const label = process.argv[3] ?? 'standard';
if (!device.startsWith('Tot ') || !/^[A-Za-z0-9 -]+$/.test(device) || !/^[a-z0-9-]+$/.test(label)) throw new Error('Use a simulator name and a simple evidence label.');
const directory = process.env.TOT_DATA_DIR ?? join(homedir(), '.local/share/tot');
const machine = await fetch('http://127.0.0.1:4317/api/machines').then(r => { if (!r.ok) throw new Error(`Host read failed: ${r.status}`); return r.json(); });
const invitation = await pairingCommand(directory, { command: 'grant', origin: machine.host.endpoint, label: `Tot iOS ${label}`, access: 'control' });
const link = invitation.origin + '/#tot-pair=' + encodeURIComponent(JSON.stringify(invitation));
const input = { link, device, label, tail: machine.host.endpoint, category: process.env.TOT_TEST_TEXT_CATEGORY ?? 'UICTContentSizeCategoryL', probe: process.env.TOT_TEST_SEND_PROBE ?? '0', appearance: process.env.TOT_TEST_APPEARANCE ?? 'light', visual: process.env.TOT_TEST_VISUAL_ONLY ?? '0', filter: process.env.TOT_UI_TEST_FILTER ?? '', configuration: process.env.TOT_TEST_CONFIGURATION ?? 'Debug' };
const python = `import json,os,subprocess,sys,re
v=json.load(sys.stdin)
os.chdir(os.path.expanduser('~/Developer/Tot-iOS-20261031'))
os.makedirs('Evidence',exist_ok=True)
env=dict(os.environ,TEST_RUNNER_TOT_TEST_PAIRING_LINK=v['link'],TEST_RUNNER_TOT_TEST_TEXT_CATEGORY=v['category'],TEST_RUNNER_TOT_TEST_RESET_CONNECTION='1',TEST_RUNNER_TOT_TEST_SEND_PROBE=v['probe'],TEST_RUNNER_TOT_TEST_APPEARANCE=v['appearance'],TEST_RUNNER_TOT_TEST_VISUAL_ONLY=v['visual'],TEST_RUNNER_TOT_TEST_TAILSCALE_URL=v['tail'])
cmd=['xcodebuild','-project','Tot.xcodeproj','-scheme','Tot iOS','-configuration',v['configuration'],'-destination','platform=iOS Simulator,name='+v['device'],'-derivedDataPath','DerivedData','-parallel-testing-enabled','NO','-collect-test-diagnostics','never','-resultBundlePath','Evidence/'+v['label']+'.xcresult','test']
if v['filter']: cmd+=['-only-testing:'+v['filter']]
p=subprocess.Popen(cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
lines=[]
trace=None
traceLog=None
video=None
with open('Evidence/'+v['label']+'.log','w') as log:
 for line in p.stdout:
  safe=line.replace(v['link'],'[private one-use pairing link]')
  log.write(safe); log.flush(); lines.append(safe)
  if 'TOT_KEYBOARD_DRAG_READY' in safe:
   video=subprocess.Popen(['xcrun','simctl','io',v['device'],'recordVideo','--codec=h264','Evidence/'+v['label']+'-keyboard.mp4'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  if 'TOT_PROFILE_READY' in safe:
   traceLog=open('Evidence/'+v['label']+'-trace.log','w')
   trace=subprocess.Popen(['xcrun','xctrace','record','--template','Time Profiler','--device',v['device']+' Simulator','--attach','Tot','--time-limit','30s','--output','Evidence/'+v['label']+'.trace','--no-prompt'],stdout=traceLog,stderr=subprocess.STDOUT)
  if 'TOT_PROFILE_' in safe or 'TOT_SEND_MEASUREMENTS' in safe or 'error:' in safe or 'Test Case ' in safe: print(safe.strip(),flush=True)
p.wait()
if video:
 import signal
 video.send_signal(signal.SIGINT);video.wait(timeout=20)
if trace:
 trace.wait(timeout=90);traceLog.close();print('Time Profiler exit status:',trace.returncode,flush=True)
output=''.join(lines).replace(v['link'],'[private one-use pairing link]')
output=re.sub(r'[0-9A-Fa-f]{8}-[0-9A-Fa-f-]{27,}','[redacted]',output)
open('Evidence/'+v['label']+'.log','w').write(output)
print('\\n'.join(output.splitlines()[-32:]))
sys.exit(p.returncode)
`;
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
const priorDevices = new Set(machine.devices.map(device => device.deviceId));
const result = await new Promise((resolve, reject) => {
  const child = spawn('ssh', ['mac', 'python3 -c ' + quote(python)], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  child.on('error', reject); child.on('close', resolve);
  child.stdin.end(JSON.stringify(input));
});
if (result !== 0) process.exitCode = result;

const after = await fetch('http://127.0.0.1:4317/api/machines').then(r => { if (!r.ok) throw new Error(`Host read failed: ${r.status}`); return r.json(); });
const owned = after.devices.filter(device => !priorDevices.has(device.deviceId) && device.label === invitation.label);
// Pairing revocations share one device registry and are acknowledged in order.
// react-doctor-disable-next-line react-doctor/async-await-in-loop
for (const device of owned) await pairingCommand(directory, { command: 'revoke', deviceId: device.deviceId });
console.log(`Revoked ${owned.length} temporary simulator pairing grant(s).`);
