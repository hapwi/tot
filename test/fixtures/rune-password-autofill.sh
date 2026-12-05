#!/usr/bin/env bash
set -euo pipefail

fixture="$(mktemp -d "/tmp/tot-password-fixture.XXXXXX")"
trap 'rm -rf -- "$fixture"' EXIT
mkdir -m 700 "$fixture"/{cache,config,data,runtime}
export TOT_PASSWORD_FIXTURE_DIR="$fixture" XDG_CACHE_HOME="$fixture/cache" XDG_CONFIG_HOME="$fixture/config"
export XDG_DATA_HOME="$fixture/data" XDG_RUNTIME_DIR="$fixture/runtime"
export XDG_CONFIG_DIRS="$fixture/config" XDG_DATA_DIRS=/usr/share
export GDK_BACKEND=wayland WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman
export TOT_PASSWORD_FIXTURE=isolated NO_AT_BRIDGE=1 LIBGL_ALWAYS_SOFTWARE=1 MESA_SHADER_CACHE_DISABLE=true
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE GNOME_KEYRING_CONTROL GNOME_KEYRING_PID DBUS_SESSION_BUS_ADDRESS

cat > "$fixture/sway.conf" <<'SWAY'
xwayland disable
output HEADLESS-1 mode 900x700
exec bash "$TOT_PASSWORD_FIXTURE_DIR/run.sh"
SWAY
cat > "$fixture/run.sh" <<'RUN'
#!/usr/bin/env bash
set -euo pipefail
trap 'status=$?; echo "$status" > "$TOT_PASSWORD_FIXTURE_DIR/result"; swaymsg exit >/dev/null 2>&1' EXIT
printf '%s' 'disposable-fixture-keyring' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
"$FIXTURE_BINARY" password_fixture_fills_the_same_document_and_never_submits --ignored --nocapture --test-threads=1
RUN
export FIXTURE_BINARY
FIXTURE_BINARY="$(realpath "${1:?pass the absolute path to the built tot_rune lib test binary}")"
timeout 50s dbus-run-session -- sway --config "$fixture/sway.conf"
exit "$(cat "$fixture/result")"
