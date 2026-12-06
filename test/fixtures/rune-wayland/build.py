"""Link the Wayland probe against the libraries from one Tot Cargo build."""
import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("messages", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    required = {"gtk", "rune", "webkit2gtk", "wry"}
    artifacts = {name: set() for name in required}
    for line in args.messages.read_text().splitlines():
        message = json.loads(line)
        if message.get("reason") != "compiler-artifact":
            continue
        name = message["target"]["name"]
        if name in artifacts:
            artifacts[name].update(
                Path(path) for path in message["filenames"] if path.endswith(".rlib")
            )
    if any(len(paths) != 1 for paths in artifacts.values()):
        parser.error("expected exactly one .rlib for each dependency from one Tot Cargo build")
    libs = {name: next(iter(paths)).resolve(strict=True) for name, paths in artifacts.items()}
    deps = {path.parent for path in libs.values()}
    if len(deps) != 1:
        parser.error("the .rlib dependencies must come from the same Cargo target directory")

    fixture = Path(__file__).resolve().parent
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    obj = output.with_suffix(".o")
    cflags = subprocess.check_output(
        ["pkg-config", "--cflags", "gtk+-3.0", "wayland-client"], text=True
    )
    subprocess.run(
        [os.environ.get("CC", "cc"), "-c", fixture / "native_pane.c", "-o", obj,
         *shlex.split(cflags)],
        check=True,
    )
    external = [arg for name, lib in sorted(libs.items()) for arg in ("--extern", f"{name}={lib}")]
    subprocess.run(
        [os.environ.get("RUSTC", "rustc"), "--edition=2024", "-D", "warnings",
         "-L", f"dependency={deps.pop()}", "-l", "wayland-client", "-C", f"link-arg={obj}",
         *external, fixture / "gtk_host.rs", "-o", output],
        check=True,
    )


if __name__ == "__main__":
    main()
