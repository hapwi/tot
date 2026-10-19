#!/bin/sh
set -eu
umask 077

usage() {
  cat <<'EOF'
Usage: sh install.sh --version VERSION [--from-dir DIRECTORY|--from-url HTTPS_DIRECTORY] [--replace]
       sh install.sh --version VERSION --development-run RUN_ID --commit FULL_SHA [--replace]

Installs the matching prebuilt Tot asset. GitHub mode uses existing gh login
for the private hapwi/tot repository and release vVERSION. No tokens in URLs.
The release and its assets must already exist; this command never publishes.
Development mode downloads an exact successful push run from the private
feat/tot-0.4.0-local-review branch. It requires the full commit SHA and Mac arm64.
It never selects a latest build or falls back to a release or another run.
--from-dir uses an already downloaded ZIP, manifest and SHA-256 file instead.
--from-url downloads those same files from an explicitly selected private HTTPS
directory. TLS verification stays enabled; no redirects or tokens are accepted.
Mac: Apple Silicon only; installs in ~/Applications. Does not launch the app.
Linux: x64 only; run from the matching complete built Tot checkout with Node 24+
and its dependencies. Uses the existing managed Linux installer and service.
--replace backs up an existing Mac Tot.app only after checking its bundle ID.
EOF
}
fail() { printf '%s\n' "$*" >&2; exit 1; }
version=
source_dir=
source_url=
development_run=
commit=
development_branch=feat/tot-0.4.0-local-review
replace=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) [ "$#" -ge 2 ] || fail 'Missing version.'; version=$2; shift 2 ;;
    --from-dir) [ "$#" -ge 2 ] || fail 'Missing asset directory.'; source_dir=$2; shift 2 ;;
    --from-url) [ "$#" -ge 2 ] || fail 'Missing private HTTPS directory.'; source_url=$2; shift 2 ;;
    --development-run) [ "$#" -ge 2 ] || fail 'Missing workflow run ID.'; development_run=$2; shift 2 ;;
    --commit) [ "$#" -ge 2 ] || fail 'Missing full commit SHA.'; commit=$2; shift 2 ;;
    --replace) replace=yes; shift ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail "Unknown argument: $1" ;;
  esac
done
printf '%s\n' "$version" | LC_ALL=C grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$' || fail 'Choose an explicit version, for example --version 0.4.0-alpha.2.'
[ -z "$source_dir" ] || [ -z "$source_url" ] || fail 'Choose either --from-dir or --from-url.'
if [ -n "$development_run$commit" ]; then
  printf '%s\n' "$development_run" | LC_ALL=C grep -Eq '^[1-9][0-9]*$' || fail 'Development mode requires an exact numeric --development-run.'
  printf '%s\n' "$commit" | LC_ALL=C grep -Eq '^[0-9a-f]{40}$' || fail 'Development mode requires --commit with its full 40-character SHA.'
  [ -z "$source_dir$source_url" ] || fail 'Development mode cannot be combined with a local or HTTPS asset source.'
fi
if [ -n "$source_url" ]; then
  case "$source_url" in https://*) ;; *) fail 'Private artifact downloads require HTTPS.' ;; esac
  case "$source_url" in *'@'*|*'?'*|*'#'*|*' '*|*'\\'*) fail 'Use an exact HTTPS directory without credentials, query strings or fragments.' ;; esac
  command -v curl >/dev/null || fail 'HTTPS downloads require curl.'
fi
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) target=darwin-arm64 ;;
  Linux/x86_64) target=linux-x64 ;;
  *) fail 'Supported targets are Apple Silicon macOS arm64 and Linux x64. Intel Mac and universal builds are unsupported.' ;;
esac
[ -z "$development_run" ] || [ "$target" = darwin-arm64 ] || fail 'GitHub development artifacts currently support Mac arm64 only. The Linux installer is unchanged.'
for required in unzip file; do command -v "$required" >/dev/null || fail "Required command missing: $required"; done
if [ "$target" = linux-x64 ]; then
  command -v node >/dev/null || fail 'The existing Linux Tot service installation requires Node 24+.'
  [ -f scripts/desktop-install.mjs ] && [ -f src/server.js ] && [ -f dist/index.html ] && [ -d node_modules ] || fail 'Run this command from the complete matching Tot checkout with its frontend already built and dependencies installed. Nothing was installed.'
  node --input-type=module -e 'import fs from "node:fs"; const p=JSON.parse(fs.readFileSync("package.json")); if(Number(process.versions.node.split(".")[0])<24 || p.name!=="tot-companion" || p.version!==process.argv[1]) process.exit(1)' "$version" || fail 'The Linux checkout version or Node runtime does not match this installation.'
fi
checkout=$(pwd)
workspace=$(mktemp -d "${TMPDIR:-/tmp}/tot-install.XXXXXX")
stage=
backup=
destination=
cleanup() {
  if [ -n "$backup" ] && [ ! -e "$destination" ] && [ -d "$backup" ]; then mv "$backup" "$destination"; fi
  [ -z "$stage" ] || rm -rf "$stage"
  rm -rf "$workspace"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
asset="Tot-$version-$target"
if [ -n "$source_dir" ]; then
  for suffix in zip manifest.json sha256; do cp "$source_dir/$asset.$suffix" "$workspace/" || fail "Missing local asset: $asset.$suffix"; done
elif [ -n "$source_url" ]; then
  for suffix in zip manifest.json sha256; do
    curl --fail --silent --show-error --proto '=https' --connect-timeout 10 --max-time 600 "${source_url%/}/$asset.$suffix" --output "$workspace/$asset.$suffix" || fail "Private artifact download failed: $asset.$suffix. Check Tailscale and the supplied download directory."
  done
else
  command -v gh >/dev/null || fail 'Private GitHub downloads require GitHub CLI. Use its supported gh auth login, or --from-dir with the private local assets.'
  gh auth status --hostname github.com >/dev/null 2>&1 || fail 'GitHub login is unavailable. Use gh auth login for an account with access to hapwi/tot. Do not paste credentials into Tot chat.'
  if [ -n "$development_run" ]; then
    repository_id=$(gh api repos/hapwi/tot --jq 'select(.full_name == "hapwi/tot" and .private == true) | .id') || fail 'Cannot read the private hapwi/tot repository.'
    [ -n "$repository_id" ] || fail 'Expected the private hapwi/tot repository.'
    run_identity=$(gh api "repos/hapwi/tot/actions/runs/$development_run" --jq '[.head_sha, .head_branch, .status, .conclusion, .path, .event, .repository.full_name, .head_repository.full_name, (.run_attempt|tostring)] | join("|")') || fail 'Workflow run is unavailable or access was denied.'
    attempt=${run_identity##*|}
    printf '%s\n' "$attempt" | LC_ALL=C grep -Eq '^[1-9][0-9]*$' || fail 'Workflow run attempt is missing.'
    [ "$run_identity" = "$commit|$development_branch|completed|success|.github/workflows/development-mac.yml|push|hapwi/tot|hapwi/tot|$attempt" ] || fail 'Run is pending, failed, or does not match the exact development workflow, repository, branch and commit. No fallback was attempted.'
    artifact_name="tot-development-$version-$target-$commit-$attempt"
    artifact_identity=$(gh api --paginate "repos/hapwi/tot/actions/runs/$development_run/artifacts?per_page=100" --jq ".artifacts[] | select(.name == \"$artifact_name\") | [.id, .expired, .workflow_run.id, .workflow_run.repository_id, .workflow_run.head_repository_id, .workflow_run.head_branch, .workflow_run.head_sha] | map(tostring) | join(\"|\")") || fail 'Cannot list workflow artifacts. Check repository access.'
    artifact_id=${artifact_identity%%|*}
    printf '%s\n' "$artifact_id" | LC_ALL=C grep -Eq '^[1-9][0-9]*$' || fail 'The exact development artifact is missing or ambiguous. It may have expired or been deleted.'
    [ "$artifact_identity" = "$artifact_id|false|$development_run|$repository_id|$repository_id|$development_branch|$commit" ] || fail 'Development artifact is expired, ambiguous, or has the wrong source identity.'
    gh run download "$development_run" --repo hapwi/tot --name "$artifact_name" --dir "$workspace" || fail 'Development artifact download failed. It may have expired or been deleted. No other build was selected.'
    printf 'Downloaded DEVELOPMENT commit %s from run %s, attempt %s, artifact %s.\n' "$commit" "$development_run" "$attempt" "$artifact_id"
  else
    gh release download "v$version" --repo hapwi/tot --pattern "$asset.zip" --pattern "$asset.manifest.json" --pattern "$asset.sha256" --dir "$workspace" || fail "Private release v$version or its $target assets are unavailable or unauthorized. Local review builds are not published automatically. Use the supplied private local downloads with --from-dir."
  fi
fi
cd "$workspace"
LC_ALL=C awk -v archive="$asset.zip" -v manifest="$asset.manifest.json" '
  length($1) != 64 || $1 ~ /[^0-9a-f]/ || NF != 2 { exit 1 }
  $2 == archive { a++; next }
  $2 == manifest { m++; next }
  { exit 1 }
  END { if (NR != 2 || a != 1 || m != 1) exit 1 }
' "$asset.sha256" || fail 'The checksum file does not describe exactly the expected archive and manifest.'
if command -v shasum >/dev/null; then shasum -a 256 -c "$asset.sha256"; else sha256sum -c "$asset.sha256"; fi
manifest_value() {
  if [ "$target" = darwin-arm64 ]; then
    plutil -extract "$1" raw -o - "$asset.manifest.json"
  else
    node -e 'const fs=require("node:fs");process.stdout.write(String(JSON.parse(fs.readFileSync(process.argv[1]))[process.argv[2]]))' "$asset.manifest.json" "$1"
  fi
}
[ "$(manifest_value schemaVersion)" = 1 ] && [ "$(manifest_value product)" = Tot ] && [ "$(manifest_value version)" = "$version" ] && [ "$(manifest_value archive)" = "$asset.zip" ] || fail 'Asset manifest identity does not match the requested version.'
[ "$(manifest_value platform)-$(manifest_value arch)" = "$target" ] || fail 'Asset manifest architecture does not match this computer.'
if [ -n "$development_run" ]; then
  [ "$(manifest_value channel)" = development ] && [ "$(manifest_value sourceRepository)" = hapwi/tot ] \
    && [ "$(manifest_value sourceBranch)" = "$development_branch" ] && [ "$(manifest_value sourceCommit)" = "$commit" ] \
    && [ "$(manifest_value workflowRunId)" = "$development_run" ] && [ "$(manifest_value workflowRunAttempt)" = "$attempt" ] || fail 'Development manifest does not match the requested exact source and workflow run.'
fi
expected_hash=$(LC_ALL=C awk -v name="$asset.zip" '$2 == name { print $1 }' "$asset.sha256")
[ "$(manifest_value sha256)" = "$expected_hash" ] || fail 'Manifest archive hash disagrees with checksums.'
unzip -tq "$asset.zip" >/dev/null || fail 'Archive integrity check failed.'
if [ "$target" = darwin-arm64 ]; then top=Tot.app; else top=Tot-linux-x64; fi
unzip -Z1 "$asset.zip" | LC_ALL=C awk -v top="$top" 'index($0,top "/")!=1 || $0 ~ /(^|\/)\.\.(\/|$)|\\/ { exit 1 }' || fail 'Unexpected archive paths.'
mkdir unpacked
unzip -q "$asset.zip" -d unpacked
if [ "$target" = darwin-arm64 ]; then
  [ "$(manifest_value bundleId)" = com.hapwi.tot ] || fail 'Unexpected Mac bundle identity.'
  app="$workspace/unpacked/Tot.app"
  plist="$app/Contents/Info.plist"
  [ "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" = com.hapwi.tot ] && [ "$(plutil -extract CFBundleShortVersionString raw -o - "$plist")" = "$version" ] && [ "$(plutil -extract CFBundleExecutable raw -o - "$plist")" = tot ] || fail 'Mac app metadata does not match the expected Tot build.'
  if [ -n "$development_run" ]; then
    identity="$app/Contents/Resources/tot-development.json"
    for key in product version platform arch channel sourceRepository sourceBranch sourceCommit workflowRunId workflowRunAttempt; do
      [ "$(plutil -extract "$key" raw -o - "$identity")" = "$(manifest_value "$key")" ] || fail "Bundled development identity disagrees with the manifest: $key."
    done
  fi
  minimum=$(plutil -extract LSMinimumSystemVersion raw -o - "$plist")
  LC_ALL=C awk -v actual="$(sw_vers -productVersion)" -v minimum="$minimum" 'BEGIN { split(actual,a,"."); split(minimum,m,"."); for(i=1;i<=3;i++){ if(a[i]+0>m[i]+0)exit 0; if(a[i]+0<m[i]+0)exit 1 } }' || fail "This Tot build requires macOS $minimum or newer."
  [ -x "$app/Contents/MacOS/tot" ] || fail 'The app executable permissions are missing.'
  file -b "$app/Contents/MacOS/tot" | LC_ALL=C grep -Eq '^Mach-O 64-bit (executable arm64|arm64 executable)(,|$)' || fail 'The app is not an arm64-only Mach-O executable.'
  applications="$HOME/Applications"
  mkdir -p "$applications"
  destination="$applications/Tot.app"
  if [ -e "$destination" ] || [ -L "$destination" ]; then
    [ ! -L "$destination" ] && [ "$replace" = yes ] || fail 'Tot.app already exists. Move it yourself, or use --replace to back up a matching Tot installation.'
    [ "$(plutil -extract CFBundleIdentifier raw -o - "$destination/Contents/Info.plist")" = com.hapwi.tot ] || fail 'An unrelated Tot.app exists. It was preserved.'
  fi
  stage=$(mktemp -d "$applications/.tot-install.XXXXXX")
  ditto "$app" "$stage/Tot.app"
  if [ -d "$destination" ]; then
    backup="$applications/Tot.app.backup-$(date +%Y%m%d%H%M%S)-$$"
    mv "$destination" "$backup"
  fi
  mv "$stage/Tot.app" "$destination"
  printf 'Installed %s. Open it in Finder and select your existing private Tot HTTPS service.\n' "$destination"
  printf 'Signing: %s. Notarization: %s. Mac launch and Gatekeeper acceptance are unverified. No macOS security settings were changed.\n' "$(manifest_value signing)" "$(manifest_value notarization)"
else
  file -b "$workspace/unpacked/Tot-linux-x64/tot" | LC_ALL=C grep -Eq '^ELF 64-bit LSB .*x86-64' || fail 'The downloaded Linux executable is not x64.'
  [ -x "$workspace/unpacked/Tot-linux-x64/tot" ] || fail 'The Linux executable permissions are missing.'
  cd "$checkout"
  node --input-type=module -e 'import fs from "node:fs"; fs.writeFileSync(process.argv[1],JSON.stringify({path:process.argv[2],platform:"linux",arch:"x64"}))' "$workspace/linux-artifact.json" "$workspace/unpacked/Tot-linux-x64"
  TOT_DESKTOP_ARTIFACT="$workspace/linux-artifact.json" node scripts/desktop-install.mjs
fi
