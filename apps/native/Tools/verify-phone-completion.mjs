import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const response = await fetch('http://127.0.0.1:4317/api/state?messages=150', { redirect: 'error' });
if (!response.ok) throw new Error(`Host read failed (${response.status}).`);
const state = await response.json();
const message = state.messages.filter(item => item.id.includes(':tot-fact:')).at(-1);
const sourceID = message?.id.split(':').slice(2).join(':');
if (!/^tot-fact:[a-f0-9]{40}$/.test(sourceID ?? '')) throw new Error('No existing worker completion is available to verify.');
const build = process.argv[2] ?? '48';
if (!/^[1-9][0-9]*$/.test(build)) throw new Error('Use a numeric development build for the evidence name.');
const stem = `completion${build}-phone`;
const test = `TEST_RUNNER_TOT_TEST_COMPLETION_ID=${sourceID} xcodebuild -project Tot.xcodeproj -scheme "Tot iOS" -configuration Release -destination "platform=iOS,name=iPhone" -derivedDataPath DerivedDataDevice -parallel-testing-enabled NO -collect-test-diagnostics never -only-testing:TotUITests/PhoneViewportTests/testFinishedResultHistory -resultBundlePath Evidence/${stem}.xcresult test-without-building`;
const command = `cd ~/Developer/Tot-iOS-20261031 && ${test} > Evidence/${stem}.log 2>&1; code=$?; tail -18 Evidence/${stem}.log; exit $code`;
await writeFile(new URL(`../Evidence/${stem}-command.json`, import.meta.url), JSON.stringify({ command: test, cwd: '~/Developer/Tot-iOS-20261031', sourceID }, null, 2) + '\n');
const result = await new Promise((resolve, reject) => {
  const child = spawn('ssh', ['mac', command], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on('error', reject);
  child.on('close', resolve);
});
if (result !== 0) process.exit(result ?? 1);
