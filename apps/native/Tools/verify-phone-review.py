"""Inspect the installed app without pairing again or sending a chat message."""
import json
import shlex
import subprocess
import sys
import re
import urllib.request

label = sys.argv[1] if len(sys.argv) > 1 else "review42-phone-acceptance"
if not re.fullmatch(r"[a-z0-9-]+", label):
    raise SystemExit("Use a simple evidence label.")

machine = json.load(urllib.request.urlopen("http://127.0.0.1:4317/api/machines"))
remote = r'''
import json, os, re, subprocess, sys
from pathlib import Path
values = json.load(sys.stdin)
root = Path.home() / "Developer/Tot-iOS-20261031"
os.chdir(root)
if (root / "Evidence/review42-phone-final-build.exit").read_text().strip() != "0":
    raise SystemExit("The signed build is not ready.")
env = dict(os.environ, TEST_RUNNER_TOT_TEST_TAILSCALE_URL=values["endpoint"])
command = ["xcodebuild", "-project", "Tot.xcodeproj", "-scheme", "Tot iOS", "-configuration", "Release",
    "-destination", "platform=iOS,name=iPhone", "-derivedDataPath", "DerivedDataDevice",
    "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never",
    "-only-testing:TotUITests/DeviceReviewTests/testInstalledPhoneReadOnly",
    "-resultBundlePath", "Evidence/" + values["label"] + ".xcresult", "test-without-building"]
process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
lines = []
with open("Evidence/" + values["label"] + ".log", "w") as log:
    for line in process.stdout:
        line = re.sub(r"\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\b", "[device redacted]", line)
        log.write(line); log.flush(); lines.append(line)
        if "Test Case " in line or "error:" in line:
            print(line.strip(), flush=True)
process.wait()
print("".join(lines[-16:]))
sys.exit(process.returncode)
'''
result = subprocess.run(
    ["ssh", "mac", "python3 -c " + shlex.quote(remote)],
    input=json.dumps({"endpoint": machine["host"]["endpoint"], "label": label}), text=True,
)
raise SystemExit(result.returncode)
