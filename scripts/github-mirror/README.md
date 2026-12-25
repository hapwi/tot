# Tot GitHub mirror

TanStack Source owns development. A systemd user timer on the maintainer's Linux machine checks Source every five minutes while the user manager is running. It catches up after downtime. It uses an isolated bare repository and the user's Git credential helpers. Only main and v-prefixed tags go to GitHub. Pushes are atomic and never force updates or delete refs. A conflict stops the push. Inspect both histories before resolving it.

Keep Source's built-in GitHub sync disabled. GitHub Actions and downloads remain on GitHub. Follow the [release policy](../../docs/release-policy.md) for stable tags created during publication.

## Set up on a replacement machine

Use one active timer. From the Tot repository with Source and GitHub Git authentication configured, run these commands once.

```sh
mirror="$HOME/.local/share/tot-github-mirror.git"
git clone --bare --single-branch --branch main --no-tags https://source.tanstack.com/hapwi/tot.git "$mirror"
git -C "$mirror" remote add github https://github.com/hapwi/tot.git
install -Dm644 -t "$HOME/.config/systemd/user" scripts/github-mirror/tot-github-mirror.{service,timer}
systemctl --user daemon-reload
systemctl --user enable --now tot-github-mirror.timer
```

Run immediately with `systemctl --user start tot-github-mirror.service`. Inspect results with `journalctl --user -u tot-github-mirror.service -n 20`. Pause with `systemctl --user disable --now tot-github-mirror.timer`.
