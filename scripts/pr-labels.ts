// Use Source's PR author and diff, never the local committer or checkout.
import { execFileSync } from 'node:child_process'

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
])

function src(...args: string[]) {
  return execFileSync('src', [...args, '--repo', repo], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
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
  const trust = pr.author.login === 'hapwi' ? 'vouch:trusted' : 'vouch:unvouched'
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
