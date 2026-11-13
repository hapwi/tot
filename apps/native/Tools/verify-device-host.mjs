import { spawn } from 'node:child_process';
import { pairingCommand } from '../../../src/pairing.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';

const repair = process.argv.includes('--repair');
const directory = process.env.TOT_DATA_DIR ?? join(homedir(), '.local/share/tot');
const machine = await fetch('http://127.0.0.1:4317/api/machines').then(r => { if (!r.ok) throw new Error(`Host read failed: ${r.status}`); return r.json(); });
const invitation = await pairingCommand(directory, { command: 'grant', origin: machine.host.endpoint, label: 'Tot native iPhone', access: 'control' });
const link = invitation.origin + '/#tot-pair=' + encodeURIComponent(JSON.stringify(invitation));
const python = `import json,os,subprocess,sys,re
v=json.load(sys.stdin)
os.chdir(os.path.expanduser('~/Developer/Tot-iOS-20261031'))
if open('Evidence/phone-build.exit').read().strip()!='0': raise SystemExit('Signed test build is not ready.')
env=dict(os.environ,TEST_RUNNER_TOT_TEST_PAIRING_LINK=v['link'],TEST_RUNNER_TOT_TEST_SEND_PROBE='0',TEST_RUNNER_TOT_TEST_VISUAL_ONLY='1',TEST_RUNNER_TOT_TEST_RESET_CONNECTION='1' if v['repair'] else '0')
cmd=['xcodebuild','-project','Tot.xcodeproj','-scheme','Tot iOS','-configuration','Debug','-destination','platform=iOS,name=iPhone','-derivedDataPath','DerivedDataDevice','-parallel-testing-enabled','NO','-collect-test-diagnostics','never','-resultBundlePath','Evidence/phone-live-host.xcresult','test-without-building']
p=subprocess.run(cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
output=p.stdout.replace(v['link'],'[private one-use pairing link]')
output=re.sub(r'[0-9A-Fa-f]{8}-[0-9A-Fa-f-]{27,}','[redacted]',output)
output=re.sub(r'\\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\\b','[redacted]',output)
open('Evidence/phone-live-host.log','w').write(output)
print('\\n'.join(output.splitlines()[-30:]))
sys.exit(p.returncode)
`;
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const code = await new Promise((resolve, reject) => {
  const child = spawn('ssh', ['mac', 'python3 -c ' + quote(python)], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  child.on('error', reject); child.on('close', resolve);
  child.stdin.end(JSON.stringify({ link, repair }));
});
if (code !== 0) process.exitCode = code;
console.log('The iPhone pairing grant is retained for the installed client. No credentials were written to disk.');
