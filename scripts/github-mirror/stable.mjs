// Publish only the Source notes for an already published, independently tagged release.
import { execFileSync } from 'node:child_process'

const source = 'https://source.tanstack.com/hapwi/tot.git'
const api = 'https://source.tanstack.com/api/v1/repos/hapwi/tot/releases'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

async function request(url, options = {}) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45000), ...options })
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
  return response
}

const version = (tag) => {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) throw new Error('Expected a stable tag.')
  const parts = tag.slice(1).split('.').map(Number)
  if (!parts.every(Number.isSafeInteger)) throw new Error('Invalid release version.')
  return parts
}
const newer = (tag, current) => {
  const a = version(tag), b = version(current)
  const i = a.findIndex((part, n) => part !== b[n])
  return i >= 0 && a[i] > b[i]
}

async function sync() {
  const github = await (await request('https://api.github.com/repos/hapwi/tot/releases/latest', {
    headers: process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {},
  })).json()
  const tag = github.tag_name
  const sha = github.target_commitish
  if (github.draft !== false || github.prerelease !== false || github.name !== `Tot ${tag}` ||
      !/^[0-9a-f]{40}$/.test(sha) || !/^\d{4}-\d\d-\d\dT/.test(github.published_at) ||
      !Number.isFinite(Date.parse(github.published_at)) ||
      github.body?.split(/\r?\n/).filter((line) => line.startsWith('Source: ')).join() !== `Source: ${sha}`) {
    throw new Error('GitHub has no verified Tot stable release at the declared commit.')
  }
  const current = await (await request(api + '/latest')).json()
  if (!current.latest || current.draft !== false || current.prerelease !== false) throw new Error('Check the current Source release.')
  if (current.tag === tag && current.targetOid !== sha) throw new Error('Source release commit differs from GitHub.')
  if (!newer(tag, 'v2.30.2') || !newer(tag, current.tag)) {
    console.log(`No new stable release. Source is at ${current.tag}.`)
    return
  }

  const ref = `refs/tags/${tag}`
  const sourceTag = git('ls-remote', '--refs', source, ref)
  if (!sourceTag) {
    console.log(`Waiting for the approved ${tag} tag on Source.`)
    return
  }
  const upstream = git('ls-remote', '--refs', 'https://github.com/hapwi/tot.git', ref)
  if (upstream !== `${sha}\t${ref}` || sourceTag !== upstream) throw new Error('Tag mismatch.')
  const depth = git('rev-parse', '--is-shallow-repository') === 'true' ? ['--unshallow'] : []
  git('fetch', '--no-tags', ...depth, source, 'refs/heads/main')
  git('merge-base', '--is-ancestor', sha, 'FETCH_HEAD')

  const page = `https://github.com/hapwi/tot/releases/tag/${tag}`
  const asset = (suffix) => {
    const name = `Tot-${tag.slice(1)}-${suffix}`
    const url = `https://github.com/hapwi/tot/releases/download/${tag}/${name}`
    if (!github.assets.some((a) =>
      a.name === name && a.state === 'uploaded' && a.size > 0 && a.browser_download_url === url)) {
      throw new Error(`Missing GitHub asset ${name}.`)
    }
    return url
  }
  const mac = asset('darwin-arm64.dmg'), linux = asset('linux-x64.AppImage')
  for (const target of ['darwin-arm64', 'linux-x64']) {
    asset(target + '.sha256')
    asset(target + '.manifest.json')
  }
  const body = [
    `Originally published ${github.published_at.slice(0, 10)} · Stable`,
    `[macOS (Apple silicon)](${mac}) · [Linux x64 (AppImage)](${linux}) · [All downloads and checksums on GitHub](${page})`,
    github.body.trim(),
  ].join('\n\n')
  if (!process.argv.includes('--publish')) {
    console.log(`Dry run for ${tag} at ${sha}.`)
    return
  }
  if (process.env.GITHUB_REPOSITORY !== 'hapwi/tot' || process.env.GITHUB_REF !== 'refs/heads/main' ||
      !['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME) || !process.env.SOURCE_RELEASE_TOKEN) {
    throw new Error('Publishing needs the Source release token on GitHub main.')
  }
  // Never retry a write blindly. A later run reads the published entry first.
  await request(api, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SOURCE_RELEASE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag, name: github.name, body, draft: false, prerelease: false }),
  })
  const entry = await (await request(api + '/tags/' + tag)).json()
  if (entry.tag !== tag || entry.targetOid !== sha || entry.draft !== false || entry.prerelease !== false || !entry.latest || entry.body?.trim() !== body) {
    throw new Error('Check the Source entry before retrying.')
  }
  console.log(entry.url)
}

await sync()
