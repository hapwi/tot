#!/bin/sh
set -eu
repo=$(cd "$SRCROOT/../rune" && pwd)
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="${TOT_RUNE_TARGET_DIR:-$BUILD_DIR/TotRune}"
set --
for arch in $ARCHS; do
  case "$PLATFORM_NAME:$arch" in
    iphoneos:arm64) target=aarch64-apple-ios ;;
    iphonesimulator:arm64) target=aarch64-apple-ios-sim ;;
    iphonesimulator:x86_64) target=x86_64-apple-ios ;;
    *) echo "Unsupported Rune build target $PLATFORM_NAME $arch" >&2; exit 1 ;;
  esac
  cargo rustc --no-default-features --crate-type staticlib --manifest-path "$repo/Cargo.toml" --target "$target" --release --locked --lib
  set -- "$@" "$CARGO_TARGET_DIR/$target/release/libtot_rune.a"
done
mkdir -p "$BUILT_PRODUCTS_DIR/Rune"
xcrun lipo -create "$@" -output "$BUILT_PRODUCTS_DIR/Rune/libtot_rune.a"
