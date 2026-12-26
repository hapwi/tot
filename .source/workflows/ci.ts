import { action, defineWorkflow, manual, pullRequest, push } from '@tanstack-source/ci'

// Checks only. Packaging, signing and releases stay in .github/workflows.
const image = 'node:26.15.1-bookworm'
const go = {
  version: '1.27.3',
  sha256: '65efbc80fdc1fa2cd2631cad5b481777a68e8725f34e89f50fc6ac714e379b40',
}

// Vite+ installs with the pinned package managers; the image provides Node.
const setupVp = action('voidzero-dev/setup-vp@12ac3887d08942687c0a9b09c59b320aacd7bf11', {
  with: { 'node-manager': false, 'run-install': false },
}) // v1.22.1
const install = { name: 'Install locked dependencies', run: 'vp install --frozen-lockfile --ignore-scripts' }
// Some tests import backend sources; Vite+ installs those with the backend's pnpm.
const installBackend = {
  name: 'Install backend dependencies',
  run: 'vp -C backend install --filter "t3..." --frozen-lockfile --ignore-scripts',
}

// The Vite+ installer that setup-vp runs, then the packages themselves.
const registry = ['viteplus.dev', 'raw.githubusercontent.com', 'cdn.jsdelivr.net', 'registry.npmjs.org', 'nodejs.org']

export default defineWorkflow('ci', {
  on: [pullRequest({ branches: ['main'] }), push({ branches: ['main'] }), manual()],
})
  .job('milestone', {
    image,
    user: 'nonroot',
    egress: registry,
    timeoutMinutes: 10,
    steps: [setupVp, install, installBackend, { name: 'Milestone', run: 'vp run test:milestone' }],
  })
  .job('harness', {
    image,
    // Root installs the system tools; the tests themselves run unprivileged.
    egress: ['deb.debian.org', ...registry],
    timeoutMinutes: 20,
    steps: [
      {
        name: 'Install the system tools the tests call',
        run: [
          'set -euo pipefail',
          "sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources",
          'apt-get update',
          'apt-get install -y --no-install-recommends zip unzip lsof iproute2 procps',
        ].join('\n'),
      },
      setupVp,
      install,
      installBackend,
      {
        name: 'Focused harness',
        // Color codes in child process output break tests that parse it.
        run: 'chown -R node: . && runuser -u node -- env HOME=/home/node FORCE_COLOR=0 node scripts/check-local.ts --focused',
      },
    ],
  })
  .job('build', {
    image,
    user: 'nonroot',
    egress: ['deb.debian.org', 'github.com', 'release-assets.githubusercontent.com', 'codeload.github.com', ...registry],
    timeoutMinutes: 20,
    steps: [
      setupVp,
      install,
      { name: 'Build the document viewers', run: 'vp run build' },
      { name: 'Build the pinned backend', run: 'vp run chat:build' },
    ],
  })
  .job('transport', {
    image,
    user: 'nonroot',
    egress: ['go.dev', 'dl.google.com', 'proxy.golang.org', 'sum.golang.org', 'storage.googleapis.com'],
    timeoutMinutes: 15,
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
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && go test -mod=readonly -timeout 5m ./...',
      },
      {
        name: 'Helper lifecycle and remote authorization',
        run: 'node --test test/builtin-tailnet.test.ts test/paired-desktop.test.ts',
      },
      {
        name: 'Build the packaged helper and notices',
        run: 'export PATH="$HOME/go/bin:$PATH"\nnode scripts/tailnet-build.ts',
      },
      {
        name: 'Compile the Mac transport',
        run: 'export PATH="$HOME/go/bin:$PATH"\ncd network/tailnet && GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/tot-tailnet-mac .',
      },
    ],
  })
