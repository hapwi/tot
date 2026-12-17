import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

DEVICE = "12345678-1234-1234-1234-123456789ABC"
OTHER = "ABCDEFAB-1234-1234-1234-123456789ABC"
RUNNER = Path(__file__).resolve().parents[1] / "Tools/simulator-qa.py"
APPLE_TOOLS = r"""
import json, os, sys, time
from pathlib import Path
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
home = Path.home()
if tool == "xcode-select":
    print("/Applications/Xcode.app/Contents/Developer")
elif tool == "xcrun":
    assert args == ["simctl", "list", "devices", "available", "-j"], args
    print(json.dumps({"devices": {"com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
        {"name": "Tot QA", "udid": os.environ["QA_DEVICE"], "isAvailable": True},
        {"name": "Tot QA", "udid": os.environ["QA_OTHER"], "isAvailable": True},
    ]}}))
elif args == ["-version"]:
    print(os.environ.get("QA_XCODE", "Xcode 27.1\nBuild version fixture"))
else:
    assert args[-1] == "test", args
    scratch = Path(os.environ["TMPDIR"])
    panels = Path(next(arg.split("=", 1)[1] for arg in args if arg.startswith("TOT_IOS_PREBUILT_PANELS=")))
    assert panels.is_dir() and (panels / "themes.json").is_file(), panels
    (scratch / "disposable").write_text("scratch output")
    result = Path(args[args.index("-resultBundlePath") + 1])
    result.mkdir()
    (result / "report").write_text("test results")
    with (home / "launches").open("a") as log:
        log.write(json.dumps({"argv": args, "scratch": str(scratch)}) + "\n")
    print("fixture log", flush=True)
    if os.environ.get("QA_WAIT"):
        while True:
            time.sleep(0.05)
    sys.exit(int(os.environ.get("QA_EXIT", "0")))
"""


class SimulatorQA(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="tot-fixture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.make_checkout(self.root)
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        for name in ("xcrun", "xcodebuild", "xcode-select"):
            command = bin_dir / name
            command.write_text(f"#!{sys.executable}\n" + APPLE_TOOLS)
            command.chmod(0o700)
        self.env = dict(os.environ, HOME=str(self.root), TMPDIR=str(self.root),
                        PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
                        QA_DEVICE=DEVICE, QA_OTHER=OTHER)
        self.launches = self.root / "launches"
        self.unrelated = self.root / "tot-ios-qa-unowned"
        self.unrelated.mkdir()
        (self.unrelated / "keep").write_text("not owned by the runner")

    @staticmethod
    def make_checkout(root):
        (root / "Tools").mkdir(parents=True)
        shutil.copyfile(RUNNER, root / "Tools/simulator-qa.py")
        shutil.copy2(RUNNER.with_name("xcodebuild.sh"), root / "Tools/xcodebuild.sh")
        builder = root / "Tools/build-panels.sh"
        builder.write_text('#!/bin/sh\nprintf "{}" > "$1/themes.json"\n')
        builder.chmod(0o700)

    def command(self, *args, checkout=None, **env):
        root = checkout or self.root
        return [sys.executable, "-B", str(root / "Tools/simulator-qa.py"), *args], dict(self.env, **env)

    def run_qa(self, *args, checkout=None, **env):
        command, environment = self.command(*args, checkout=checkout, **env)
        return subprocess.run(command, env=environment, capture_output=True, text=True, timeout=15)

    def records(self):
        return [json.loads(line) for line in self.launches.read_text().splitlines()]

    def test_reuse_caches_and_keep_distinct_evidence_on_failure(self):
        for code in (0, 65):
            result = self.run_qa("--device", DEVICE, "--label", "retry", QA_EXIT=str(code))
            self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        first, second = self.records()
        derived = lambda record: record["argv"][record["argv"].index("-derivedDataPath") + 1]
        self.assertEqual(derived(first), derived(second))
        first_rust = next(arg for arg in first["argv"] if arg.startswith("TOT_RUNE_TARGET_DIR="))
        self.assertIn(first_rust, second["argv"])
        self.assertIn("platform=iOS Simulator,id=" + DEVICE, first["argv"])
        self.assertIn("-parallel-testing-enabled", first["argv"])
        self.assertEqual([p.read_text() for p in self.root.glob("Evidence/retry-*/Tests.xcresult/report")],
                         ["test results", "test results"])
        self.assertEqual([p.read_text() for p in self.root.glob("Evidence/retry-*/xcodebuild.log")],
                         ["fixture log\n", "fixture log\n"])
        self.assertEqual(list(self.root.glob("tot-ios-qa-*")), [self.unrelated])
        self.assertEqual((self.unrelated / "keep").read_text(), "not owned by the runner")
        changed = self.run_qa("--device", DEVICE, QA_XCODE="another Xcode")
        self.assertEqual(changed.returncode, 0, changed.stderr)
        self.assertNotEqual(derived(self.records()[-1]), derived(first))

    def test_ambiguous_name_and_read_only_report(self):
        result = self.run_qa("--device", "Tot QA")
        self.assertEqual(result.returncode, 1)
        self.assertIn("No device was created", result.stderr)
        result = self.run_qa("--report", "--device", DEVICE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Simulator DerivedData:", result.stdout)
        self.assertIn("Test evidence:", result.stdout)
        self.assertFalse(self.launches.exists())
        self.assertFalse((self.root / "Library/Caches/dev.tot.native-qa").exists())
        self.assertFalse((self.root / "Evidence").exists())

    def test_concurrency_and_disconnect_remove_only_finished_scratch(self):
        command, env = self.command("--device", DEVICE, "--cancel-on-stdin-close", QA_WAIT="1")
        checkout = self.root / "other-checkout"
        self.make_checkout(checkout)
        with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              stdin=subprocess.PIPE, text=True) as active:
            try:
                end = time.monotonic() + 5
                while not self.launches.exists() and time.monotonic() < end:
                    time.sleep(0.05)
                [record] = self.records()
                scratch = Path(record["scratch"])
                self.assertEqual((scratch / "disposable").read_text(), "scratch output")
                duplicate = self.run_qa("--device", DEVICE, checkout=checkout)
                self.assertIn("device-" + DEVICE, duplicate.stderr)
                same_cache = self.run_qa("--device", OTHER)
                self.assertIn("build-", same_cache.stderr)
                independent = self.run_qa("--device", OTHER, checkout=checkout)
                self.assertEqual(independent.returncode, 0, independent.stderr)
                self.assertTrue(scratch.exists())
                active.stdin.close()
                active.stdin = None
                stdout, stderr = active.communicate(timeout=15)
                self.assertEqual(active.returncode, 128 + signal.SIGTERM, stdout + stderr)
                self.assertFalse(scratch.exists())
            finally:
                if active.poll() is None:
                    active.terminate()
                    active.wait(timeout=15)
        retry = self.run_qa("--device", DEVICE)
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertEqual(len(self.records()), 3)


if __name__ == "__main__":
    unittest.main()
