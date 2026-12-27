import { cache, defineWorkflow, manual, pullRequest, push } from '@tanstack-source/ci'

// Checks only. Packaging, signing and releases stay in .github/workflows.
const image = 'buildpack-deps:bookworm'
const bloodObjects = 'backend/blood/.blood/ci-objects'
const go = {
  version: '1.27.3',
  sha256: '65efbc80fdc1fa2cd2631cad5b481777a68e8725f34e89f50fc6ac714e379b40',
}

// These checks consume only the Go module and pinned workflow settings.
// Neither binary leaves the job. Keep installing Go for partial cache hits.
const transportCache = {
  inputs: ['network/tailnet/**', '.source/workflows/ci.ts', 'go.work*', 'network/go.work*'],
}

// JavaScript is confined to viewer and client packaging tools.
const registry = ['registry.npmjs.org']
const asUser = `runuser -u totci -- env HOME=/home/totci FORCE_COLOR=0 BLOOD_OBJ_CACHE="$PWD/${bloodObjects}"`
const client = (command: string) =>
  `bash scripts/ci-bun.sh bash -euc 'bun install --frozen-lockfile --ignore-scripts && ${command}'`

// Keep both cells under build so they inherit its Blood download permissions.
const blood = (command: string) =>
  `${asUser} PATH="/usr/lib/llvm-19/bin:$PATH" BLOOD_CC=/usr/bin/clang-19 bash scripts/ci-blood.sh ${command}`

const prepare = (name: string, packages: string) => ({
  name,
  run: [
    'set -euo pipefail',
    "sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources",
    'apt-get update',
    // A transient HTTP 400 on one .deb can cost another full runner queue.
    // Retry installation once, keeping downloaded packages and the same index.
    `installTools=(apt-get install -y --no-install-recommends curl git zip unzip ${packages})`,
    '"${installTools[@]}" || "${installTools[@]}"',
    'useradd --create-home --shell /bin/bash totci',
    'chown -R totci: .',
  ].join('\n'),
})

// Source reuses a passing job only within the same PR and always checks
// the workflow itself. Include new files by default, except for the Go module.
const docs = ['!docs/**', '!README.md', '!CHANGELOG.md']
const nativeApps = ['!apps/native/**', '!apps/rune/**']
const clientInputs = ['**', ...docs, '!backend/blood/**', '!backend/blood-fixtures/**', '!network/tailnet/**']

export default defineWorkflow('ci', {
  on: [pullRequest({ branches: ['main'] }), push({ branches: ['main'] }), manual()],
})
  .job('milestone', {
    image,
    user: 'nonroot',
    inputs: [...clientInputs, ...nativeApps],
    egress: registry,
    timeoutMinutes: 10,
    steps: [{ name: 'Check viewer and desktop packaging types', run: client('bun run typecheck') }],
  })
  .job('harness', {
    image,
    // Desktop packaging tests read Rune assets and Rust sources.
    inputs: clientInputs,
    egress: ['deb.debian.org', ...registry],
    timeoutMinutes: 15,
    steps: [
      prepare('Prepare desktop packaging tools', 'binutils procps'),
      { name: 'Desktop packaging and update contracts', run: `${asUser} ${client('bun run test:client')}` },
    ],
  })
  .job('build', {
    matrix: { task: ['package', 'integration'] },
    failFast: false,
    image,
    // Compare the full PR with main, or a push with the last green revision.
    // Missing base (including a shallow checkout) or a diff error runs the job.
    checkout: { depth: 8 },
    if: async (ctx) => {
      if (!ctx.base || ctx.event === 'manual') return true
      const unrelated = ['apps/rune', 'apps/native', 'docs', 'README.md', 'CHANGELOG.md']
      const excludes = unrelated.map((path) => `:(top,exclude,literal)${path}`)
      const diff = await ctx.sh.nothrow`git diff --quiet --no-renames ${ctx.base} ${ctx.head} -- . ${excludes}`
      return diff.code !== 0
    },
    egress: ['deb.debian.org', 'github.com', 'release-assets.githubusercontent.com', 'codeload.github.com', ...registry],
    inputs: ['**', ...docs, ...nativeApps],
    timeoutMinutes: 30,
    env: { TOT_CI_FIXTURE_DIR: 'backend/blood-fixtures/.blood/ci-peers' },
    steps: [
      // Restore before prepare transfers the checkout to the non-root build user.
      // Blood keys objects by compiler and emitted code. Never reuse test verdicts.
      {
        name: 'Restore Blood compiler objects',
        do: async (ctx) => {
          const { stdout } = await ctx.sh`git rev-parse HEAD:scripts/ci-blood.sh`
          const task = Object.values(ctx.matrix).join('-') || 'host'
          await cache({ key: `blood-objects-${task}-${stdout.trim()}`, paths: [bloodObjects] }).do(ctx)
        },
      },
      prepare('Prepare the native toolchain', 'clang-19 lld-19 binutils sqlite3 socat libdigest-sha-perl lsof iproute2 procps'),
      {
        name: 'Restore integration test helpers',
        if: (ctx) => ctx.matrix.task !== 'package',
        do: async (ctx) => {
          // Standalone fixture package, build driver, compiler pin and runner settings.
          // Only an exact match may supply executables for the integration suite.
          const inputs = [
            'backend/blood-fixtures', 'scripts/blood', 'scripts/tot',
            'scripts/ci-blood.sh', 'scripts/ci-fixtures.sh', '.source/workflows/ci.ts',
          ]
          const { stdout } = await ctx.sh`runuser -u totci -- git rev-parse ${inputs.map((path) => 'HEAD:' + path)}`
          const dir = ctx.env.TOT_CI_FIXTURE_DIR
          await cache({ key: `peers-${stdout.trim().split('\n').join('-')}`, paths: [dir] }).do(ctx)
          // Blood also writes its compiler store beside ci-peers on a miss.
          await ctx.sh`mkdir -p ${dir} && chown -R totci: backend/blood-fixtures/.blood`
        },
      },
      {
        name: 'Build the document viewers',
        if: (ctx) => ctx.matrix.task === 'package',
        run: `${asUser} ${client('bun run build')}`,
      },
      {
        name: 'Package the Blood host and check delivery and recovery',
        if: (ctx) => ctx.matrix.task === 'package',
        run: blood('scripts/tot check-host'),
      },
      {
        name: 'Run host integration tests',
        if: (ctx) => ctx.matrix.task === 'integration',
        // Each integration test launches a host with its own worker pool.
        run: blood('env BLOOD_JOBS=4 scripts/tot suite host'),
      },
    ],
  })
  .job('transport', {
    image,
    user: 'nonroot',
    inputs: ['network/tailnet/**', 'go.work*', 'network/go.work*'],
    egress: ['go.dev', 'dl.google.com', 'proxy.golang.org', 'sum.golang.org', 'storage.googleapis.com'],
    timeoutMinutes: 15,
    // A new PR may have no cached result yet. Only skip when Git proves
    // the module, its workspace and the pinned tools match the base.
    checkout: { depth: 8 },
    if: async (ctx) => {
      if (!ctx.base || ctx.event === 'manual') return true
      const inputs = ['network/tailnet', ':(glob)go.work*', ':(glob)network/go.work*', '.source/workflows']
      const diff = await ctx.sh.nothrow`git diff --quiet --no-renames ${ctx.base} ${ctx.head} -- ${inputs}`
      return diff.code !== 0
    },
    env: { GOTOOLCHAIN: 'local' },
    steps: [
      {
        name: 'Install pinned Go',
        run: [
          'set -euo pipefail',
          `curl -fsSL -o /tmp/go.tar.gz https://go.dev/dl/go${go.version}.linux-amd64.tar.gz`,
          `echo "${go.sha256}  /tmp/go.tar.gz" | sha256sum -c -`,
          'tar -C "$HOME" -xzf /tmp/go.tar.gz',
        ].join('\n'),
      },
      {
        name: 'Private transport tests',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && go test -mod=readonly -timeout 5m ./...',
      },
      {
        name: 'Compile the Linux transport',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /tmp/tot-tailnet .',
      },
      {
        name: 'Compile the Mac transport',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/tot-tailnet-mac .',
      },
    ],
  })
