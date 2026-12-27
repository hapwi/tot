import { defineWorkflow, manual, schedule } from '@tanstack-source/ci'

// Run on protected main. A tag-triggered run cannot write Source releases.
// GitHub owns the binaries. Only add notes for a new, already mirrored tag.
export default defineWorkflow('stable', {
  on: [schedule('23 * * * *'), manual()],
}).job('notes', {
  image: 'buildpack-deps:bookworm',
  user: 'nonroot',
  permissions: { push: ['tags'] },
  egress: ['api.github.com', 'github.com'],
  timeoutMinutes: 5,
  steps: [{
    name: 'Verify the stable release and link its GitHub downloads',
    do: async (ctx) => {
      const local = ctx.trust === 'local'
      if (!local && (ctx.trust !== 'protected' || ctx.ref !== 'refs/heads/main' || ctx.env.TSS_REPO !== 'hapwi/tot')) {
        throw new Error('Release notes require the protected hapwi/tot main branch.')
      }

      const version = (tag: string) => {
        if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) throw new Error('Expected a stable tag.')
        const parts = tag.slice(1).split('.').map(Number)
        if (!parts.every(Number.isSafeInteger)) throw new Error('Invalid release version.')
        return parts
      }
      const newer = (tag: string, current: string) => {
        const a = version(tag), b = version(current)
        const i = a.findIndex((part, n) => part !== b[n])
        return i >= 0 && a[i] > b[i]
      }
      const github = JSON.parse((await ctx.sh`curl -qfsS --retry 2 --max-time 30 https://api.github.com/repos/hapwi/tot/releases/latest`).stdout)
      const tag = github.tag_name
      const sha = github.target_commitish
      if (github.draft !== false || github.prerelease !== false || github.name !== `Tot ${tag}` ||
          !/^[0-9a-f]{40}$/.test(sha) || !/^\d{4}-\d\d-\d\dT/.test(github.published_at) ||
          !Number.isFinite(Date.parse(github.published_at)) ||
          github.body?.split(/\r?\n/).filter((line: string) => line.startsWith('Source: ')).join() !== `Source: ${sha}`) {
        throw new Error('GitHub has no verified Tot stable release at the declared commit.')
      }
      const api = `${ctx.env.TSS_FORGE_URL}/repos/hapwi/tot/releases`
      const current = JSON.parse((local ? await ctx.sh`src api repos/hapwi/tot/releases/latest` : await ctx.sh`printf '%s\\n' "Authorization: Bearer $TSS_TOKEN" |
        curl -qfsS --retry 2 --max-time 30 -H @- ${api + '/latest'}`).stdout)
      if (!current.latest || current.draft !== false || current.prerelease !== false) throw new Error('Check the current Source release.')
      if (current.tag === tag && current.targetOid !== sha) throw new Error('Source release commit differs from GitHub.')
      if (!newer(tag, 'v2.30.2') || !newer(tag, current.tag)) {
        ctx.summary(`No new stable release. Source is at ${current.tag}.`)
        return
      }

      const ref = `refs/tags/${tag}`
      const upstream = (await ctx.sh`git ls-remote --refs https://github.com/hapwi/tot.git ${ref}`).stdout.trim()
      const source = (await ctx.sh`git ls-remote --refs origin ${ref}`).stdout.trim()
      if (!source) {
        ctx.summary(`Waiting for the approved ${tag} tag on Source.`)
        return
      }
      if (upstream !== `${sha}\t${ref}` || source !== upstream) throw new Error('The stable tags must match the GitHub release commit.')
      await ctx.sh`if test "$(git rev-parse --is-shallow-repository)" = true; then
        git fetch --no-tags --unshallow origin refs/heads/main
      fi
      git merge-base --is-ancestor ${sha} ${ctx.head}`

      const page = `https://github.com/hapwi/tot/releases/tag/${tag}`
      const asset = (suffix: string) => {
        const name = `Tot-${tag.slice(1)}-${suffix}`
        const url = `https://github.com/hapwi/tot/releases/download/${tag}/${name}`
        if (!github.assets.some((a: {name: string, state: string, size: number, browser_download_url: string}) =>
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
      if (local) {
        ctx.summary(`Dry run for ${tag} at ${sha}. No release was published.`)
        return
      }
      const payload = JSON.stringify({ tag, name: github.name, body, draft: false, prerelease: false })
      // Never retry a write blindly. A later run reads the published entry first.
      await ctx.sh`printf '%s\\n' "Authorization: Bearer $TSS_TOKEN" |
        curl -qfsS --max-time 45 -H @- -H 'Content-Type: application/json' --data-binary ${payload} -o /dev/null ${api}`
      const entry = JSON.parse((await ctx.sh`printf '%s\\n' "Authorization: Bearer $TSS_TOKEN" |
        curl -qfsS --retry 2 --max-time 30 -H @- ${api + '/tags/' + tag}`).stdout)
      if (entry.tag !== tag || entry.targetOid !== sha || entry.draft !== false || entry.prerelease !== false || !entry.latest || entry.body?.trim() !== body) {
        throw new Error('Check the Source entry before retrying.')
      }
      ctx.summary(`[${tag} on Source](${entry.url}) · [Downloads on GitHub](${page})`)
    },
  }],
})
