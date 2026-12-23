"""Exercise the private proxy's HTTP handoff on loopback with disposable devices."""
import http.client
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time

authority = "tot.fixture.ts.net"
public = "https://" + authority


def check(local, db):
    def request(path, body=None, *, owner=False, headers=None, status=200):
        client = http.client.HTTPConnection(local.removeprefix("http://"), timeout=4)
        fields = {} if owner else {
            "Host": authority, "X-Forwarded-Host": authority, "X-Forwarded-Proto": "https",
            "X-Forwarded-For": "192.0.2.1", "Sec-Fetch-Site": "same-origin"}
        if body is not None:
            fields.update({"Origin": local if owner else public, "Content-Type": "application/json",
                           "X-Tot-Request": "1"})
        fields.update(headers or {})
        fields = {k: v for k, v in fields.items() if v is not None}
        client.request("GET" if body is None else "POST", path,
                       None if body is None else json.dumps(body), fields)
        response = client.getresponse()
        assert response.status == status, (path, response.status, status)
        if path.startswith("/api/events") and status == 200:
            return response
        with response:
            data = response.read()
            client.close()
            if status >= 400:
                assert not response.headers.get("Set-Cookie")
                return
            return json.loads(data), response.headers

    machines = "/api/machines"
    access = "/api/device-access"
    local_view = request(machines, owner=True)[0]
    instance = local_view["instanceId"]
    assert local_view["host"]["endpoint"] == public
    assert not request(access, owner=True)[0]["requiresPairing"]
    assert request(access)[0] == {"requiresPairing": True, "paired": False}
    request(machines, status=401)
    for change in [{"Host": local[7:]}, {"X-Forwarded-Host": "other.invalid"},
                   {"X-Forwarded-For": None}, {"X-Forwarded-Proto": "http"}, {"Forwarded": "for=x"}]:
        request(machines, headers=change, status=403)

    def pair(scope):
        invite = request(machines + "/invite", {"origin": public, "access": scope}, owner=True)[0]
        body = {"code": invite["code"], "deviceLabel": "Browser"}
        identity = {"X-Tot-Instance": instance}
        device, fields = request("/pairing/exchange", body, headers=identity, status=201)
        request("/pairing/exchange", body, headers=identity, status=401)
        value = "tot-device=" + device["accessToken"]
        assert fields.get_all("Set-Cookie") == [value + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=34560000"]
        return device["deviceId"], {"Cookie": "theme=dark; " + value}

    reader, cookie = pair("read")
    assert request(access, headers=cookie)[0]["paired"]
    view, fields = request(machines, headers=cookie)
    assert fields["X-Tot-Instance"] == instance and len(fields.get_all("Set-Cookie")) == 1
    assert view["host"]["currentDeviceId"] == reader and not view["host"]["canManageDevices"]
    assert not view["host"]["canManageHost"] and "tokenHash" not in str(view) and "accessToken" not in str(view)
    assert not request("/api/terminals", headers=cookie)[0]["canStop"]
    request("/api/terminals", headers={**cookie, "Sec-Fetch-Site": None}, status=403)
    request(machines, headers={"Cookie": cookie["Cookie"] + "; " + cookie["Cookie"]}, status=401)
    request(machines, headers={**cookie, "Origin": public, "X-Tot-Instance": instance}, status=401)
    request(machines, headers={**cookie, "Origin": public, "X-Tot-Instance": instance,
                               "Authorization": "Bearer invalid"}, status=401)
    request(machines, headers={**cookie, "Sec-Fetch-Site": "cross-site"}, status=403)
    request(machines + "?token=x", headers=cookie, status=400)
    update = "/api/environments/local"
    request(update, {"enabled": False}, headers=cookie, status=403)
    for expiry in [int(time.time() * 1000) + 60000, 1]:
        with db:
            db.execute("UPDATE settings SET value=json_set(value,'$[0].expiresAt',?) WHERE key='pairing:devices'", (expiry,))
        if expiry > 1:
            renewed = request(machines, headers=cookie)[1]["Set-Cookie"]
            assert 0 < int(renewed.split("Max-Age=")[1]) <= 60
    request(machines, headers=cookie, status=401)
    assert not request(access, headers=cookie)[0]["paired"]
    control, cookie = pair("control")
    for change in [{"Origin": None}, {"Origin": "https://other.invalid"}, {"X-Tot-Request": None}]:
        request(update, {"enabled": False}, headers={**cookie, **change}, status=403)
    assert request(update, {"enabled": False}, headers=cookie)[0]["ok"]
    with request("/api/events?chatUpdates=1&live=1", headers=cookie) as events:
        assert events.headers["Set-Cookie"] and events.readline().strip() == b"data: ready"
        assert events.readline().strip() == b""
        request(machines + "/revoke", {"deviceId": control}, owner=True)
        assert events.readline() == b""
    request(machines, headers=cookie, status=401)
    assert not request(access, headers=cookie)[0]["paired"]


with tempfile.TemporaryDirectory(prefix="tot-browser-") as folder:
    binary = Path(sys.argv[1]).resolve()
    for bad in ["http://" + authority, public + "/", public + ":0", public + ":443",
                public + "?x", "https://user@" + authority, "https://a..net"]:
        result = subprocess.run([binary], cwd=folder, env={"HOME": folder, "TOT_PUBLIC_ORIGIN": bad},
                                capture_output=True, timeout=3)
        assert result.returncode == 1 and b"Invalid private HTTPS origin" in result.stderr, bad
    with subprocess.Popen([binary], cwd=folder, env={"HOME": folder, "TOT_PUBLIC_ORIGIN": public},
                          stdout=subprocess.PIPE, text=True) as child:
        try:
            origin = child.stdout.readline().strip()
            assert origin.startswith("http://127.0.0.1:")
            with sqlite3.connect(Path(folder) / "tot-dev.sqlite") as db:
                check(origin, db)
        finally:
            child.terminate()
            child.wait(timeout=5)
    print("Forwarded browser pairing, scope, expiry, revocation and stream isolation passed")
