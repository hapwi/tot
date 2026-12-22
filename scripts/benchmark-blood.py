"""Run from a clean Tot snapshot with both sets of CLIs on PATH."""
import hashlib
from pathlib import Path
import statistics
import subprocess
import time

fixtures = sorted(Path("backend/apps/server/src/orchestration-v2/testkit/fixtures").glob("*/*.ndjson"))
if not fixtures:
    raise SystemExit("Run from the Tot repository root")

cases = [
    ("rg", "bgrep", ["-n", "-F", "WorkerProgress", "backend"]),
    ("rg", "bgrep", ["-n", "-F", "Provider", "backend"]),
    ("rg", "bgrep", ["-n", "worker|thread", "src"]),
    ("rg", "bgrep", ["-n", "-F", "nonexistentZZz", "backend"]),
    ("fd", "bfd", ["-t", "f", "-e", "ts", ".", "backend"]),
    ("fd", "bfd", ["-t", "f", "worker", "."]),
    ("du", "bdu", ["-sk", "backend"]),
    ("jq", "bjq", ["-r", ".type", *fixtures]),
    ("jq", "bjq", ["-r", ".type", fixtures[0]]),
    ("awk", "bawk", ["{print $1}", *fixtures]),
    ("awk", "bawk", ["NR == 2 {print $4}", "README.md"]),
]

print(f"{len(fixtures)} transcripts. Median ms, 20 paired runs after two warmups.")
for baseline, candidate, args in cases:
    times = [[], []]
    expected = None
    for trial in range(22):
        for index in ((0, 1) if trial % 2 == 0 else (1, 0)):
            command = [(baseline, candidate)[index], *args]
            start = time.perf_counter_ns()
            result = subprocess.run(command, capture_output=True, timeout=30)
            elapsed = (time.perf_counter_ns() - start) / 1e6
            status = 1 if "nonexistentZZz" in args else 0
            if result.returncode != status or result.stderr:
                raise SystemExit(f"{command[:4]} exited {result.returncode}: {result.stderr[:200]}")
            output = result.stdout
            if baseline in ("rg", "fd"):
                output = b"".join(sorted(output.splitlines(keepends=True)))
            if bool(output) != (status == 0):
                raise SystemExit(f"Unexpected empty or nonempty result for {command[:4]}")
            digest = hashlib.sha256(output).hexdigest()
            if expected is None:
                expected = digest
            if digest != expected:
                raise SystemExit(f"Output mismatch for {command[:4]}: {digest} vs {expected}")
            if trial >= 2:
                times[index].append(elapsed)
    before, after = map(statistics.median, times)
    print(f"{baseline}/{candidate} {args[:3]} {before:.2f} {after:.2f} {before/after:.2f}x {digest}")
