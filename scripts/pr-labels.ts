// Use Source's PR author and diff, never the local committer or checkout.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = 'hapwi/tot'
const sizes = [
  [10, 'size:XS', '0e8a16'],
  [30, 'size:S', '5ebd47'],
  [100, 'size:M', 'fbca04'],
  [500, 'size:L', 'f9a03f'],
  [1000, 'size:XL', 'd93f0b'],
  [Infinity, 'size:XXL', 'b60205'],
] as const
const colors = new Map<string, string>([
  ...sizes.map(([, name, color]) => [name, color] as const),
  ['vouch:trusted', '1f883d'],
  ['vouch:unvouched', 'fbca04'],
  ['vouch:denounced', 'd1242f'],
])

function src(...args: string[]) {
  return execFileSync('src', [...args, '--repo', repo], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

const owner = JSON.parse(execFileSync('src', ['repo', 'view', repo, '--json', 'owner'], {
  encoding: 'utf8',
})).owner.login

// Use Vouch's forge-independent API. Never let a PR provide its own trust list.
let vouchDir: string | undefined
function authorLabel(login: string) {
  if (login === owner) return 'vouch:trusted'
  if (!vouchDir) {
    vouchDir = mkdtempSync(join(tmpdir(), 'tot-vouch-'))
    process.on('exit', () => rmSync(vouchDir!, { recursive: true, force: true }))
    execFileSync('git', [
      '-c', 'advice.detachedHead=false', 'clone', '--quiet', '--depth=1', '--revision=d66fa29a64600490892131ad87597c30c91fcac4', // v1.5.0
      'https://github.com/mitchellh/vouch.git', vouchDir,
    ])
    src('repo', 'read-file', 'VOUCHED.td', '--ref', 'main', '--output', join(vouchDir, 'trust.td'))
  }
  const status = execFileSync('mise', [
    'exec', 'nu@0.118.0', '--', 'nu', '--no-config-file', '-c',
    'use ./vouch/file.nu "from td"; use ./vouch/lib.nu check-user; open trust.td | check-user $env.TOT_HANDLE --default-platform source',
  ], { cwd: vouchDir, env: { ...process.env, TOT_HANDLE: `source:${login}` }, encoding: 'utf8' }).trim()
  switch (status) {
    case 'vouched': return 'vouch:trusted'
    case 'denounced': return 'vouch:denounced'
    case 'unknown': return 'vouch:unvouched'
    default: throw new Error(`Unexpected Vouch response: ${status}`)
  }
}

type Pull = {
  author: { login: string }
  state: string
  labels: { name: string }[]
  files: { path: string; additions: number; deletions: number }[]
}

function sync(number: string) {
  const pr: Pull = JSON.parse(src('pr', 'view', number, '--json', 'author,state,labels,files'))
  if (pr.state !== 'OPEN') return

  let total = 0
  let nonTest = 0
  for (const file of pr.files) {
    const lines = file.additions + file.deletions
    total += lines
    if (!/(^|\/)(__tests__|tests?|testkit)\/|(^|[/.])(tests?|spec|story|browser|integration)\.|_test\./.test(file.path)) {
      nonTest += lines
    }
  }
  // Test-only PRs still get a meaningful size.
  const lines = nonTest || total
  const size = sizes.find(([limit]) => lines < limit)![1]
  const trust = authorLabel(pr.author.login)
  const wanted = [size, trust]
  const current = pr.labels.map(label => label.name)
  const edits = [
    ...wanted.filter(name => !current.includes(name)).flatMap(name => ['--add-label', name]),
    ...current.filter(name => colors.has(name) && !wanted.includes(name)).flatMap(name => ['--remove-label', name]),
  ]
  if (edits.length) src('pr', 'edit', number, ...edits)
  console.log(`#${number} ${size} (${lines} lines) ${trust}`)
}

const [target] = process.argv.slice(2)
if (target === '--all') {
  const labels: { name: string }[] = JSON.parse(src('label', 'list', '--limit', '1000', '--json', 'name'))
  for (const [name, color] of colors) {
    if (!labels.some(label => label.name === name)) src('label', 'create', name, '--color', color)
  }
  const pulls: { number: number }[] = JSON.parse(src('pr', 'list', '--state', 'open', '--limit', '1000', '--json', 'number'))
  for (const pull of pulls) sync(String(pull.number))
} else if (/^[1-9]\d*$/.test(target)) {
  sync(target)
} else {
  throw new Error('Usage: bun scripts/pr-labels.ts <PR number | --all>')
}
