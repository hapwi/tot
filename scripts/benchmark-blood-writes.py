"""Compare complete local write workflows in a disposable tree. Requires both CLI sets."""
import hashlib
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import time


def snapshot(root):
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        info = path.lstat()
        if path.is_symlink():
            raise ValueError(path)
        digest.update(os.fsencode(path.relative_to(root)) + b"\0")
        digest.update(info.st_mode.to_bytes(4, "big"))
        if path.is_file():
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def run(root, command, output=subprocess.PIPE):
    result = subprocess.run(command, cwd=root, stdout=output, stderr=subprocess.PIPE,
                            check=True, timeout=30)
    if result.stderr:
        raise ValueError(result.stderr[:200])
    return result.stdout


def change(root, tool):
    if tool in ("rg", "bgrep", "fd", "bfd"):
        edit = tool in ("rg", "bgrep")
        args = ["-l", "-0", "-F", "old_label", "tree"] if edit else ["-0", "-t", "f", "-e", "pending", ".", "tree"]
        names = run(root, [tool, *args]).split(b"\0")
        if names.pop() != b"":
            raise ValueError("Missing NUL terminator")
        for name in names:
            path = root / os.fsdecode(name)
            if not path.resolve().is_relative_to(root / "tree") or path.is_symlink():
                raise ValueError(path)
            if edit:
                tmp = path.with_suffix(".tmp")
                tmp.write_bytes(path.read_bytes().replace(b"old_label", b"new_label"))
                tmp.chmod(path.stat().st_mode)
                tmp.replace(path)
            else:
                path.rename(path.with_suffix(".done"))
        return

    if tool in ("jq", "bjq"):
        target, args = "data.jsonl", ["-c", ".enabled = true", "data.jsonl"]
    elif tool in ("awk", "bawk"):
        target, args = "rows.txt", ["{print $1, $2+1}", "rows.txt"]
    else:
        target, args = "sizes.txt", ["-sk", "tree"]
    tmp = root / "stage"
    with tmp.open("xb") as stream:
        run(root, [tool, *args], stream)
    tmp.replace(root / target)


def benchmark(root, pair, reset, reference):
    reset()
    initial = snapshot(root)
    reference()
    expected = snapshot(root)
    if expected == initial:
        raise ValueError("No changes")
    times = [[], []]
    for trial in range(22):
        for side in ((0, 1) if trial % 2 == 0 else (1, 0)):
            reset()
            if snapshot(root) != initial:
                raise ValueError("Fixture reset failed")
            start = time.perf_counter_ns()
            change(root, pair[side])
            elapsed = (time.perf_counter_ns() - start) / 1e6
            if snapshot(root) != expected:
                raise ValueError(f"Unexpected tree after {pair[side]}")
            if trial >= 2:
                times[side].append(elapsed)
    before, after = map(statistics.median, times)
    print(f"{'/'.join(pair)} {before:.2f} ms -> {after:.2f} ms {before/after:.2f}x {expected}", flush=True)


with tempfile.TemporaryDirectory() as directory:
    root = Path(directory).resolve()
    tree = root / "tree"
    targets = []
    for i in range(128):
        folder = tree / f"package {i}"
        folder.mkdir(parents=True)
        for j in range(16):
            path = folder / (f"résumé {i}.pending" if j == 0 else f"{j}.txt")
            path.write_bytes(b"ordinary line\n" * 512)
            if j == 0:
                targets.append(path)

    def labels(label):
        for path in targets:
            path.write_bytes(label * 512)
            path.chmod(0o750)

    benchmark(root, ("rg", "bgrep"), lambda: labels(b"old_label\n"), lambda: labels(b"new_label\n"))

    def rename(suffix):
        for path in targets:
            path.with_suffix(suffix).rename(path.with_suffix(".done" if suffix == ".pending" else ".pending"))

    rename(".pending")
    benchmark(root, ("fd", "bfd"), lambda: rename(".done"), lambda: rename(".pending"))
    report = root / "sizes.txt"
    benchmark(root, ("du", "bdu"), lambda: report.unlink(missing_ok=True),
              lambda: report.write_bytes(run(root, ["du", "-sk", "tree"])))

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory).resolve()
    data = root / "data.jsonl"
    source = b"".join(b'{"id":%d,"enabled":false,"name":"sample"}\n' % i for i in range(50000))
    benchmark(root, ("jq", "bjq"), lambda: data.write_bytes(source),
              lambda: data.write_bytes(source.replace(b"false", b"true")))
    rows = root / "rows.txt"
    source = b"".join(b"item %d\n" % i for i in range(250000))
    benchmark(root, ("awk", "bawk"), lambda: rows.write_bytes(source),
              lambda: rows.write_bytes(b"".join(b"item %d\n" % (i + 1) for i in range(250000))))

    # Both filters can emit partial output before reporting malformed JSON.
    for tool in ("jq", "bjq"):
        data.write_bytes(b'{"enabled":false}\n{"id":')
        original = snapshot(root)
        try:
            change(root, tool)
        except subprocess.CalledProcessError as error:
            if error.returncode != 5:
                raise
            (root / "stage").unlink()
        else:
            raise ValueError(f"{tool} accepted truncated JSON")
        if snapshot(root) != original:
            raise ValueError(f"{tool} changed the input on failure")
    print("Malformed JSON left both inputs intact.")
