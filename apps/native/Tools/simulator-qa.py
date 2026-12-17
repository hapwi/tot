#!/usr/bin/env python3
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid

PROJECT = Path(__file__).resolve().parents[1]
CACHE = Path.home() / "Library/Caches/dev.tot.native-qa"
EVIDENCE = PROJECT / "Evidence"


def output(*args):
    return subprocess.check_output(args, cwd=PROJECT, text=True).strip()


def simulator(selector):
    devices = json.loads(output("xcrun", "simctl", "list", "devices", "available", "-j"))
    eligible = [
        device for runtime, entries in devices["devices"].items()
        if runtime.startswith("com.apple.CoreSimulator.SimRuntime.iOS-")
        for device in entries if device.get("isAvailable") is True and device["name"].startswith("Tot ")
    ]
    matches = [
        device for device in eligible
        if device["udid"].lower() == selector.lower() or device["name"] == selector
    ]
    if len(matches) != 1:
        raise RuntimeError("Choose one existing iOS QA simulator by UDID. No device was created.")
    device = matches[0]
    device["udid"] = str(uuid.UUID(device["udid"])).upper()
    return device


def build_cache():
    developer = os.environ.get("DEVELOPER_DIR") or output("xcode-select", "-p")
    version = output("xcodebuild", "-version")
    identity = json.dumps([str(PROJECT), str(Path(developer).resolve()), version, platform.machine()])
    return CACHE / "build" / hashlib.sha256(identity.encode()).hexdigest()[:24]


def report(cache, device):
    paths = {"Simulator DerivedData": cache / "DerivedData", "Simulator Rust cache": cache / "Rust",
             "Test evidence": EVIDENCE}
    if device and device.get("dataPath"):
        paths["Selected simulator data"] = Path(device["dataPath"])
    subprocess.run(["df", "-Pk", str(PROJECT), str(Path.home()), tempfile.gettempdir()], check=True)
    for label, path in paths.items():
        print(f"{label}: {path}", flush=True)
        if path.exists():
            subprocess.run(["du", "-skx", str(path)], check=True)
    leases = [CACHE / "leases" / ("build-" + cache.name)]
    if device:
        leases.append(CACHE / "leases" / ("device-" + device["udid"]))
    for lease in leases:
        if lease.exists():
            print(f"Active or interrupted QA lease: {lease}")


def group_alive(pid):
    try:
        os.killpg(pid, 0)
    except ProcessLookupError:
        return False
    return True


class Run:
    def __init__(self):
        self.processes = []
        self.interrupted = None

    def cancel(self, signum, _frame):
        self.interrupted = signum
        for child in self.processes:
            if child.returncode is None:
                self.send(child, signal.SIGTERM)

    @staticmethod
    def send(child, sig):
        with contextlib.suppress(ProcessLookupError):
            os.killpg(child.pid, sig)

    def start(self, args, **kwargs):
        if self.interrupted is not None:
            raise InterruptedError("QA cancelled")
        child = subprocess.Popen(args, start_new_session=True, cwd=PROJECT, **kwargs)
        self.processes.append(child)
        if self.interrupted is not None:
            self.send(child, signal.SIGTERM)
        return child

    def lines(self, stream):
        pending = b""
        while self.interrupted is None:
            if not select.select([stream], [], [], 0.2)[0]:
                continue
            chunk = os.read(stream.fileno(), 65536)
            if not chunk:
                break
            *lines, pending = (pending + chunk).split(b"\n")
            for line in lines:
                yield (line + b"\n").decode(errors="replace")
        if pending and self.interrupted is None:
            yield pending.decode(errors="replace")

    def stop(self):
        for sig in (signal.SIGTERM, signal.SIGKILL):
            for child in self.processes:
                if child.poll() is None:
                    self.send(child, sig)
            limit = time.monotonic() + 5
            while time.monotonic() < limit:
                for child in self.processes:
                    child.poll()
                if not any(group_alive(child.pid) for child in self.processes):
                    return True
                time.sleep(0.05)
        return False


def test(args, cache, device):
    udid = device["udid"]
    run = Run()
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, run.cancel)
    if args.cancel_on_stdin_close:
        def wait_for_disconnect():
            while os.read(sys.stdin.fileno(), 4096):
                pass
            os.kill(os.getpid(), signal.SIGTERM)

        threading.Thread(target=wait_for_disconnect, daemon=True).start()

    leases = []
    scratch = None
    owner = {}
    status = 1
    try:
        for key in ("device-" + udid, "build-" + cache.name):
            lease = CACHE / "leases" / key
            lease.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            try:
                lease.mkdir(mode=0o700)
            except FileExistsError:
                raise RuntimeError(f"QA resource already leased: {lease}. Use another target or retry after its owner finishes.") from None
            leases.append(lease)
            (lease / "owner.json").write_text(json.dumps({"pid": os.getpid(), "checkout": str(PROJECT)}))

        EVIDENCE.mkdir(exist_ok=True)
        evidence = Path(tempfile.mkdtemp(prefix=args.label + "-", dir=EVIDENCE))
        scratch = Path(tempfile.mkdtemp(prefix="tot-ios-qa-"))
        scratch_identity = scratch.lstat()
        owner = {"pid": os.getpid(), "checkout": str(PROJECT), "evidence": str(evidence),
                 "scratch": str(scratch), "simulator": udid, "buildCache": str(cache)}
        for lease in leases:
            (lease / "owner.json").write_text(json.dumps(owner))
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        env = dict(os.environ, TMPDIR=str(scratch) + "/", TOT_RUNE_TARGET_DIR=str(cache / "Rust"))
        command = [
            str(PROJECT / "Tools/xcodebuild.sh"), "-project", "Tot.xcodeproj", "-scheme", "Tot iOS",
            "-configuration", args.configuration, "-destination", "platform=iOS Simulator,id=" + udid,
            "-derivedDataPath", str(cache / "DerivedData"),
            "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never",
            "-resultBundlePath", str(evidence / "Tests.xcresult"),
        ]
        if args.only_testing:
            command.append("-only-testing:" + args.only_testing)
        # Also pass this as a build setting so Xcode's Run Script sees it.
        command += ["TOT_RUNE_TARGET_DIR=" + env["TOT_RUNE_TARGET_DIR"], "test"]
        print(f"QA evidence: {evidence}", flush=True)
        with (evidence / "xcodebuild.log").open("w", buffering=1) as log, contextlib.ExitStack() as extra:
            build = run.start(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            video = trace = None
            secret = env.get("TEST_RUNNER_TOT_TEST_PAIRING_LINK")
            for line in run.lines(build.stdout):
                safe = line.replace(secret, "[private one-use pairing link]") if secret else line
                if secret:
                    safe = re.sub(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", "[redacted]", safe, flags=re.I)
                log.write(safe)
                if any(marker in safe for marker in ("error:", "Test Case ", "** TEST ", "TOT_PROFILE_", "TOT_SEND_MEASUREMENTS")):
                    print(safe, end="", flush=True)
                if not args.capture_probes or run.interrupted is not None:
                    continue
                if "TOT_KEYBOARD_DRAG_READY" in safe and video is None:
                    video = run.start(
                        ["xcrun", "simctl", "io", udid, "recordVideo", "--codec=h264",
                         str(evidence / "keyboard.mp4")], env=env, stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL)
                if "TOT_PROFILE_READY" in safe and trace is None:
                    trace_log = extra.enter_context((evidence / "trace.log").open("w"))
                    trace = run.start(
                        ["xcrun", "xctrace", "record", "--template", "Time Profiler",
                         "--device", udid, "--attach", "Tot", "--time-limit", "30s",
                         "--output", str(evidence / "profile.trace"), "--no-prompt"],
                        env=env, stdout=trace_log, stderr=subprocess.STDOUT)
            if run.interrupted is not None:
                raise InterruptedError("QA cancelled")
            status = build.wait()
            if video and video.poll() is None:
                run.send(video, signal.SIGINT)
                video.wait(timeout=20)
            if trace:
                print(f"Time Profiler exit status: {trace.wait(timeout=90)}", flush=True)
    except InterruptedError:
        if run.interrupted is None:
            raise
    finally:
        if run.stop():
            if scratch and scratch.exists():
                if not os.path.samestat(scratch_identity, scratch.lstat()) or scratch.is_symlink():
                    raise RuntimeError(f"Scratch path changed. Retained along with its QA leases: {scratch}")
                shutil.rmtree(scratch)
            for lease in reversed(leases):
                (lease / "owner.json").unlink(missing_ok=True)
                lease.rmdir()
        else:
            print(f"Could not confirm QA processes exited. Retained scratch and leases: {owner}", file=sys.stderr)
            status = 1
    if run.interrupted is not None:
        return 128 + run.interrupted
    return 128 - status if status < 0 else status


def main():
    parser = argparse.ArgumentParser(description="Run Tot simulator QA with reusable caches and separate evidence.")
    parser.add_argument("--device", help="Existing iOS QA simulator UDID (or an unambiguous exact name)")
    parser.add_argument("--label", default="qa")
    parser.add_argument("--configuration", choices=["Debug", "Release"], default="Debug")
    parser.add_argument("--only-testing")
    parser.add_argument("--capture-probes", action="store_true")
    parser.add_argument("--cancel-on-stdin-close", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--report", action="store_true", help="Report cache, evidence and selected simulator size without changing them")
    args = parser.parse_args()
    if not args.report and not args.device:
        parser.error("--device is required for QA")
    if not re.fullmatch(r"[a-z0-9-]{1,64}", args.label):
        parser.error("--label must contain 1 to 64 lowercase letters, digits or hyphens")
    device = simulator(args.device) if args.device else None
    cache = build_cache()
    if args.report:
        report(cache, device)
        return 0
    return test(args, cache, device)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
