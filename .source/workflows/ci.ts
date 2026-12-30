import { cache, defineWorkflow, manual, pullRequest, push } from '@tanstack-source/ci'

// Checks only. Packaging, signing and releases stay in .github/workflows.
const image = 'buildpack-deps:bookworm'
const bloodObjects = '/home/totci/.cache/blood-objects'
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
const asUser = 'runuser -u totci -- env HOME=/home/totci FORCE_COLOR=0'
const client = (command: string) =>
  `bash scripts/ci-bun.sh bash -euc 'bun install --frozen-lockfile --ignore-scripts && ${command}'`

// Source caps each PR job's egress at its permissions on main.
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

// requireAll rejects skipped jobs. Guard steps instead, so an unaffected
// job succeeds without installing tools. Missing history runs the checks.
// prepare() hands the checkout to totci after the first step.
const affected = (paths: string[]) => async (ctx) => {
  if (!ctx.base || ctx.event === 'manual') return true
  const diff = await ctx.sh.nothrow`git -c safe.directory="$PWD" diff --quiet --no-renames ${ctx.base} ${ctx.head} -- ${paths}`
  return diff.code !== 0
}
const hostChanged = affected(['.', ...['apps/rune', 'apps/native', 'docs', 'README.md', 'CHANGELOG.md']
  .map((path) => `:(top,exclude,literal)${path}`)])
const transportChanged = affected(['network/tailnet', ':(glob)go.work*', ':(glob)network/go.work*', '.source/workflows'])
const runeDirs = ['apps/rune', 'vendor/rune', 'vendor/browser-pane']
const runeFiles = [
  'src/shared/app-themes.ts',
  'public/favicon.png', 'scripts/host-update-bridge.sh', 'scripts/ci-blood.sh', 'package.json',
]
const runeChanged = affected([...runeDirs, ...runeFiles])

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
    image,
    // Compare the full PR with main, or a push with the last green revision.
    // Missing base (including a shallow checkout) or a diff error runs the job.
    checkout: { depth: 8 },
    egress: ['deb.debian.org', 'github.com', 'release-assets.githubusercontent.com', 'codeload.github.com', ...registry],
    inputs: ['**', ...docs, ...nativeApps],
    timeoutMinutes: 30,
    env: { TOT_CI_FIXTURE_DIR: 'backend/blood-fixtures/.blood/ci-peers' },
    steps: [
      { if: hostChanged, ...prepare('Prepare the native toolchain', 'clang-19 lld-19 binutils sqlite3 socat libdigest-sha-perl lsof iproute2 procps') },
      // Blood 0.0.23+ requires BLOOD_OBJ_CACHE outside the checkout.
      // Blood keys objects by compiler and emitted code. Never reuse test verdicts.
      {
        if: hostChanged,
        name: 'Restore Blood compiler objects and locked packages',
        do: async (ctx) => {
          const { stdout: bloodRev } = await ctx.sh`runuser -u totci -- git rev-parse HEAD:scripts/ci-blood.sh`
          await cache({ key: `blood-objects-v2-host-${bloodRev.trim()}`, paths: [bloodObjects] }).do(ctx)
          const { stdout: pkgRevs } = await ctx.sh`runuser -u totci -- git rev-parse HEAD:backend/blood/package.lock HEAD:backend/blood/engine/upstream.lock HEAD:scripts/ci-blood.sh`
          await cache({ key: `blood-pkg-v1-${pkgRevs.trim().split('\n').join('-')}`, paths: ['/home/totci/.cache/blood'] }).do(ctx)
          const { stdout: bunRev } = await ctx.sh`runuser -u totci -- git rev-parse HEAD:bun.lock`
          await cache({ key: `bun-cache-v1-${bunRev.trim()}`, paths: ['/home/totci/.bun/install/cache'] }).do(ctx)
          await ctx.sh`mkdir -p ${bloodObjects} /home/totci/.cache/blood /home/totci/.bun/install/cache && chown -R totci: /home/totci/.cache /home/totci/.bun && chmod 700 ${bloodObjects}`
        },
      },
      {
        if: hostChanged,
        name: 'Restore integration test helpers',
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
      { if: hostChanged, name: 'Build the document viewers', run: `${asUser} ${client('bun run build')}` },
      {
        if: hostChanged,
        name: 'Package the Blood host, check startup, memory and transfer budgets, and test integration',
        // Each integration test launches a host with its own worker pool.
        run: `${asUser} BLOOD_OBJ_CACHE="${bloodObjects}" PATH="/usr/lib/llvm-19/bin:$PATH" BLOOD_CC=/usr/bin/clang-19 BLOOD_JOBS=4 bash scripts/ci-blood.sh scripts/tot check-host --suite`,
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
    env: { GOTOOLCHAIN: 'local' },
    steps: [
      {
        if: transportChanged,
        name: 'Install pinned Go',
        run: [
          'set -euo pipefail',
          `curl -fsSL -o /tmp/go.tar.gz https://go.dev/dl/go${go.version}.linux-amd64.tar.gz`,
          `echo "${go.sha256}  /tmp/go.tar.gz" | sha256sum -c -`,
          'tar -C "$HOME" -xzf /tmp/go.tar.gz',
        ].join('\n'),
      },
      {
        if: transportChanged,
        name: 'Private transport tests',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && go test -mod=readonly -timeout 5m ./...',
      },
      {
        if: transportChanged,
        name: 'Compile the Linux transport',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /tmp/tot-tailnet .',
      },
      {
        if: transportChanged,
        name: 'Compile the Mac transport',
        cache: transportCache,
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/tot-tailnet-mac .',
      },
    ],
  })
  .job('rune', {
    image: 'rust:1.99.1-bookworm',
    checkout: { depth: 8 },
    inputs: [...runeDirs.map((path) => `${path}/**`), ...runeFiles],
    egress: ['deb.debian.org', 'github.com', 'release-assets.githubusercontent.com',
      'codeload.github.com', 'index.crates.io', 'static.crates.io'],
    timeoutMinutes: 45,
    steps: [
      {
        if: runeChanged,
        ...prepare('Prepare Rune dependencies',
          'clang-19 lld-19 libdigest-sha-perl libwebkit2gtk-4.1-dev libasound2-dev libpulse-dev libsqlite3-dev cmake'),
      },
      {
        if: runeChanged,
        name: 'Check the Linux desktop client',
        run: `${asUser} CARGO_HOME=/home/totci/.cargo PATH="/usr/local/cargo/bin:/usr/lib/llvm-19/bin:$PATH" BLOOD_CC=/usr/bin/clang-19 bash scripts/ci-blood.sh cargo check --locked --jobs 3 --manifest-path apps/rune/Cargo.toml --features bundled-desktop`,
      },
    ],
  })
  .requireAll('checks', { needs: ['milestone', 'harness', 'build', 'transport', 'rune'] })
