"""Exercise authenticated private networking over real local offline TLS proxies.

Uses ephemeral self-signed certificates, disposable HOME and data directories,
and loopback-only listeners. Never makes external connections, installs files,
or activates system services.
"""
from contextlib import closing
import http.client
import json
from pathlib import Path
import platform
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, quote, urlparse


def generate_ephemeral_certs(directory: Path, hostnames: list[str]) -> tuple[Path, Path, Path]:
    ca_key = directory / "ca.key"
    ca_crt = directory / "ca.crt"
    srv_key = directory / "server.key"
    srv_csr = directory / "server.csr"
    srv_crt = directory / "server.crt"
    ca_ext = directory / "ca.cnf"
    ca_ext.write_text(
        "[req]\n"
        "distinguished_name=dn\n"
        "x509_extensions=v3_ca\n"
        "prompt=no\n"
        "[dn]\n"
        "CN=Tot Offline Fixture CA\n"
        "[v3_ca]\n"
        "basicConstraints=critical,CA:TRUE,pathlen:0\n"
        "keyUsage=critical,keyCertSign,cRLSign\n"
        "subjectKeyIdentifier=hash\n"
        "authorityKeyIdentifier=keyid:always,issuer\n"
    )
    ext = directory / "san.cnf"
    san = ",".join(f"DNS:{name}" for name in hostnames)
    ext.write_text(
        f"subjectAltName={san}\n"
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
        "subjectKeyIdentifier=hash\n"
        "authorityKeyIdentifier=keyid,issuer\n"
    )
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
         "-keyout", str(ca_key), "-out", str(ca_crt), "-days", "1",
         "-config", str(ca_ext)],
        check=True, capture_output=True,
    )
    subprocess.run(
        ["openssl", "req", "-newkey", "rsa:2048", "-nodes",
         "-keyout", str(srv_key), "-out", str(srv_csr),
         "-subj", f"/CN={hostnames[0]}"],
        check=True, capture_output=True,
    )
    subprocess.run(
        ["openssl", "x509", "-req", "-in", str(srv_csr),
         "-CA", str(ca_crt), "-CAkey", str(ca_key), "-CAcreateserial",
         "-out", str(srv_crt), "-days", "1", "-extfile", str(ext)],
        check=True, capture_output=True,
    )
    return ca_crt, srv_crt, srv_key


class OfflineTlsProxy:
    """Loopback TLS reverse proxy mirroring network/tailnet/main.go's proxyFor."""

    def __init__(self, upstream_host: str, upstream_port: int, certfile: Path, keyfile: Path):
        self.upstream_host = upstream_host
        self.upstream_port = upstream_port
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(certfile=str(certfile), keyfile=str(keyfile))
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(64)
        self.port = self.listener.getsockname()[1]
        self._stop = threading.Event()
        self._active: list[socket.socket] = []
        self._lock = threading.Lock()
        self._thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._thread.start()

    def _track(self, sock: socket.socket):
        with self._lock:
            self._active.append(sock)

    def _untrack(self, sock: socket.socket):
        with self._lock:
            if sock in self._active:
                self._active.remove(sock)

    def close(self):
        self._stop.set()
        try:
            self.listener.close()
        except OSError:
            pass
        with self._lock:
            for sock in list(self._active):
                try:
                    sock.close()
                except OSError:
                    pass
            self._active.clear()
        self._thread.join(timeout=2)

    def _accept_loop(self):
        while not self._stop.is_set():
            try:
                raw, addr = self.listener.accept()
            except OSError:
                break
            threading.Thread(target=self._handle, args=(raw, addr[0]), daemon=True).start()

    def _handle(self, raw: socket.socket, client_ip: str):
        tls_conn = None
        upstream = None
        try:
            tls_conn = self.context.wrap_socket(raw, server_side=True)
            self._track(tls_conn)
            tls_conn.settimeout(10)
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = tls_conn.recv(65536)
                if not chunk:
                    return
                buf += chunk
                if len(buf) > 131072:
                    return
            head, body = buf.split(b"\r\n\r\n", 1)
            lines = head.decode("latin-1").split("\r\n")
            if not lines:
                return
            request_line = lines[0]
            headers: list[tuple[str, str]] = []
            content_length = 0
            in_host = ""
            for line in lines[1:]:
                if ":" not in line:
                    continue
                name, value = line.split(":", 1)
                value = value.strip()
                lower = name.lower()
                if lower == "host":
                    in_host = value
                    continue
                # Mirror network/tailnet/main.go's proxyFor + httputil.ReverseProxy Rewrite:
                # strip incoming tailscale-*, forwarded, and client x-forwarded-*.
                if lower.startswith("tailscale-") or lower == "forwarded" or lower.startswith("x-forwarded-"):
                    continue
                if lower == "connection":
                    continue
                if lower == "content-length":
                    content_length = int(value)
                headers.append((name, value))
            while len(body) < content_length:
                chunk = tls_conn.recv(min(65536, content_length - len(body)))
                if not chunk:
                    return
                body += chunk

            out_lines = [
                request_line,
                f"Host: {in_host}",
                "X-Forwarded-Proto: https",
                f"X-Forwarded-Host: {in_host}",
                f"X-Forwarded-For: {client_ip}",
                "Connection: close",
            ]
            for name, value in headers:
                out_lines.append(f"{name}: {value}")
            payload = ("\r\n".join(out_lines) + "\r\n\r\n").encode("latin-1") + body[:content_length]

            upstream = socket.create_connection((self.upstream_host, self.upstream_port), timeout=5)
            self._track(upstream)
            upstream.settimeout(None)
            upstream.sendall(payload)
            tls_conn.settimeout(None)
            # Flush every chunk immediately (FlushInterval: -1 semantics for SSE).
            while True:
                chunk = upstream.recv(16384)
                if not chunk:
                    break
                tls_conn.sendall(chunk)
        except OSError:
            pass
        finally:
            if upstream is not None:
                self._untrack(upstream)
                try:
                    upstream.close()
                except OSError:
                    pass
            if tls_conn is not None:
                self._untrack(tls_conn)
                try:
                    tls_conn.close()
                except OSError:
                    pass
            else:
                try:
                    raw.close()
                except OSError:
                    pass


class ResolvedHTTPSConnection(http.client.HTTPSConnection):
    """Connects over TCP to 127.0.0.1 while verifying TLS SAN for a private hostname."""

    def __init__(self, hostname: str, port: int, context: ssl.SSLContext, timeout: float = 5):
        super().__init__(hostname, port, timeout=timeout, context=context)
        self._sni_hostname = hostname

    def connect(self):
        raw = socket.create_connection(("127.0.0.1", self.port), self.timeout)
        self.sock = self._context.wrap_socket(raw, server_hostname=self._sni_hostname)


def read_sse_frame(response: http.client.HTTPResponse) -> str | None:
    lines: list[bytes] = []
    while True:
        line = response.readline()
        if not line:
            assert not lines, f"truncated SSE frame: {lines!r}"
            return None
        if not line.strip():
            return b"".join(lines).decode()
        lines.append(line)


def read_sse_event(response: http.client.HTTPResponse, name: str) -> dict:
    prefix = f"event: {name}\ndata: "
    for _ in range(12):
        frame = read_sse_frame(response)
        assert frame is not None, f"stream closed before event {name}"
        cleaned = "".join(line for line in frame.splitlines(keepends=True) if not line.startswith("id: "))
        if cleaned.startswith(prefix):
            return json.loads(cleaned[len(prefix):])
    raise AssertionError(f"event {name} not received")


def assert_sse_closes(response: http.client.HTTPResponse, max_buffered: int = 4):
    seen = 0
    while True:
        frame = read_sse_frame(response)
        if frame is None:
            return
        seen += 1
        assert seen <= max_buffered, f"SSE stayed open after revocation: {frame!r}"


class HostFixture:
    def __init__(self, binary: Path, root: Path, hostname: str, ca_crt: Path, srv_crt: Path, srv_key: Path,
                 extra_env: dict[str, str] | None = None):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self.hostname = hostname
        self.ca_context = ssl.create_default_context(cafile=str(ca_crt))
        self.proxy = OfflineTlsProxy("127.0.0.1", 1, srv_crt, srv_key)
        self.authority = f"{hostname}:{self.proxy.port}"
        self.public = f"https://{self.authority}"
        env = {"HOME": str(self.root), "PATH": "/usr/bin:/bin", "TOT_PUBLIC_ORIGIN": self.public}
        if extra_env:
            env.update(extra_env)
        self.proc = subprocess.Popen(
            [str(binary)], cwd=str(self.root), env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        self.local = self.proc.stdout.readline().strip()
        assert self.local.startswith("http://127.0.0.1:"), (
            self.local, self.proc.stderr.read() if self.proc.poll() is not None else "running"
        )
        self.local_port = int(self.local.rsplit(":", 1)[1])
        self.proxy.upstream_port = self.local_port

    def close(self):
        self.proxy.close()
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)

    def local_request(self, method: str, path: str, body=None, headers: dict[str, str | None] | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.local_port, timeout=5)
        fields: dict[str, str] = {}
        if body is not None:
            fields.update({"Origin": self.local, "Content-Type": "application/json", "X-Tot-Request": "1"})
        if headers:
            for k, v in headers.items():
                if v is None:
                    fields.pop(k, None)
                else:
                    fields[k] = v
        conn.request(method, path, None if body is None else json.dumps(body), fields)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, res.headers, data

    def tls_open(self, method: str, path: str, body=None, headers: dict[str, str | None] | None = None):
        conn = ResolvedHTTPSConnection(self.hostname, self.proxy.port, self.ca_context, timeout=6)
        fields: dict[str, str] = {"Host": self.authority}
        if body is not None:
            fields.setdefault("Content-Type", "application/json")
        if headers:
            for k, v in headers.items():
                if v is None:
                    fields.pop(k, None)
                else:
                    fields[k] = v
        payload = None if body is None else (body if isinstance(body, (bytes, str)) else json.dumps(body))
        conn.request(method, path, payload, fields)
        res = conn.getresponse()
        return conn, res

    def tls_request(self, method: str, path: str, body=None, headers: dict[str, str | None] | None = None):
        conn, res = self.tls_open(method, path, body, headers)
        data = res.read()
        conn.close()
        return res.status, res.headers, data


def build_pairing_link(invitation: dict) -> str:
    encoded = quote(json.dumps(invitation, separators=(",", ":")), safe="-_.!~*'()")
    return f"{invitation['origin']}/#tot-pair={encoded}"


def parse_pairing_link(link: str) -> dict:
    parsed = urlparse(link)
    assert parsed.scheme == "https" and parsed.path == "/" and not parsed.query and parsed.fragment
    params = parse_qs(parsed.fragment, strict_parsing=True)
    invitation = json.loads(params["tot-pair"][0])
    assert invitation["protocol"] == "tot-pairing-v1"
    link_origin = f"{parsed.scheme}://{parsed.netloc}"
    assert invitation["origin"] == link_origin and invitation["endpoint"] == link_origin
    assert len(invitation["code"]) == 43
    return invitation


def seed_git_project_and_worker(host: HostFixture, repo: Path):
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "fixture@tot.invalid"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Fixture"], cwd=repo, check=True)
    (repo / "README.md").write_text("initial\n")
    subprocess.run(["git", "add", "README.md"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)
    (repo / "README.md").write_text("changed\n")
    status, _, data = host.local_request("POST", "/api/projects/add", {"workspaceRoot": str(repo), "title": "Fixture Repo"})
    assert status == 200, (status, data)
    project_id = json.loads(data)["id"]

    with closing(sqlite3.connect(host.root / "tot-dev.sqlite")) as hdb, \
            closing(sqlite3.connect(host.root / "tot-dev.execution.sqlite")) as edb:
        env = json.loads(hdb.execute("SELECT value FROM settings WHERE key='connection'").fetchone()[0])["environmentId"]
        with edb:
            edb.execute(
                """INSERT INTO orchestration_v2_projection_threads VALUES(?,?,'Worker Task','codex',
                   'approval-required','default',NULL,'now','now',NULL,NULL,'{"modelSelection":{"model":"offline"}}','codex')""",
                ("worker-a", project_id),
            )
            edb.execute(
                """INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,
                   ordinal,type,status,updated_at,payload_json) VALUES('item-1','worker-a',1,
                   'assistant_message','completed','now','{"text":"initial worker reply"}')"""
            )
    return project_id, env


def exercise_release_mode(binary: Path, root: Path, ca_crt: Path, srv_crt: Path, srv_key: Path):
    bundle = root / "bundle"
    data_dir = root / "release-data"
    bundle.mkdir(parents=True, mode=0o700)
    data_dir.mkdir(parents=True, mode=0o700)
    data_dir.chmod(0o700)
    arch = "x64" if platform.machine() in ("x86_64", "AMD64") else "arm64"
    os_name = "linux" if sys.platform.startswith("linux") else "darwin"
    (bundle / "tot-host-release.json").write_text(json.dumps({
        "product": "Tot", "version": "0.1.0",
        "sourceCommit": "0123456789abcdef0123456789abcdef01234567",
        "platform": os_name, "arch": arch,
    }))
    stub_codex = bundle / "codex-stub"
    stub_codex.write_text("#!/bin/sh\nexit 0\n")
    stub_codex.chmod(0o700)

    # Pick an ephemeral loopback port for packaged TOT_PORT.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]

    proxy = OfflineTlsProxy("127.0.0.1", port, srv_crt, srv_key)
    hostname = "tot-a.fixture.ts.net"
    authority = f"{hostname}:{proxy.port}"
    public = f"https://{authority}"
    env = {
        "HOME": str(root / "release-home"),
        "PATH": "/usr/bin:/bin",
        "TOT_HOST_RELEASE": "1",
        "TOT_PORT": str(port),
        "TOT_DATA_DIR": str(data_dir),
        "TOT_BLOOD_CODEX": str(stub_codex),
        "TOT_PUBLIC_ORIGIN": public,
    }
    (root / "release-home").mkdir(mode=0o700)
    proc = subprocess.Popen(
        [str(binary)], cwd=str(bundle), env=env,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        announced = proc.stdout.readline().strip()
        assert announced == f"http://127.0.0.1:{port}", (announced, proc.stderr.read() if proc.poll() is not None else "running")
        ctx = ssl.create_default_context(cafile=str(ca_crt))
        conn = ResolvedHTTPSConnection(hostname, proxy.port, ctx, timeout=5)
        conn.request("GET", "/api/device-access", headers={"Host": authority})
        res = conn.getresponse()
        body = json.loads(res.read())
        conn.close()
        assert res.status == 200 and body == {"requiresPairing": True, "paired": False}
        assert res.headers.get("X-Tot-Instance") is None

        # Verify local owner reports release version and managed public endpoint.
        local_conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        local_conn.request("GET", "/api/machines")
        local_res = local_conn.getresponse()
        machines = json.loads(local_res.read())
        local_conn.close()
        assert local_res.status == 200
        assert machines["host"]["version"] == "0.1.0"
        assert machines["host"]["endpoint"] == public
        assert machines["host"]["networkManaged"] is True
    finally:
        proxy.close()
        proc.terminate()
        proc.wait(timeout=5)


def main():
    binary = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory(prefix="tot-private-net-") as folder:
        root = Path(folder)
        ca_crt, srv_crt, srv_key = generate_ephemeral_certs(
            root,
            ["tot-a.fixture.ts.net", "tot-b.fixture.ts.net"],
        )
        host_a = HostFixture(binary, root / "host-a", "tot-a.fixture.ts.net", ca_crt, srv_crt, srv_key)
        host_b = HostFixture(binary, root / "host-b", "tot-b.fixture.ts.net", ca_crt, srv_crt, srv_key)
        try:
            # Seed distinct host profiles and a git checkout + worker thread on Host A.
            st, _, _ = host_a.local_request("POST", "/api/profile/name", {"name": "Host Alpha"})
            assert st == 200
            st, _, _ = host_b.local_request("POST", "/api/profile/name", {"name": "Host Beta"})
            assert st == 200
            project_a, _ = seed_git_project_and_worker(host_a, root / "repo-a")

            st, hdrs, data = host_a.local_request("GET", "/api/machines")
            assert st == 200
            machines_a = json.loads(data)
            instance_a = machines_a["instanceId"]
            assert hdrs["X-Tot-Instance"] == instance_a
            assert machines_a["host"]["endpoint"] == host_a.public
            assert machines_a["host"]["networkManaged"] is True

            st, _, data = host_b.local_request("GET", "/api/machines")
            assert st == 200
            instance_b = json.loads(data)["instanceId"]
            assert instance_a != instance_b

            # 1. Spoofed proxy headers on direct loopback are rejected without leaking instanceId.
            for bad in [
                {"Host": host_a.authority},
                {"X-Forwarded-For": "100.64.0.2"},
                {"Tailscale-User-Login": "spoof@example.com"},
                {"Forwarded": "for=127.0.0.1"},
            ]:
                st, hdrs, _ = host_a.local_request("GET", "/api/machines", headers=bad)
                assert st == 403 and hdrs.get("X-Tot-Instance") is None, (bad, st)

            # 2. Proxy strips client-spoofed headers; unauthenticated TLS requests fail closed
            #    without leaking X-Tot-Instance or route existence (401, never 404/405).
            st, hdrs, data = host_a.tls_request(
                "GET", "/api/device-access",
                headers={"Tailscale-User-Login": "spoof@example.com", "Forwarded": "for=127.0.0.1", "X-Forwarded-For": "127.0.0.1"},
            )
            assert st == 200 and json.loads(data) == {"requiresPairing": True, "paired": False}
            assert hdrs.get("X-Tot-Instance") is None and hdrs.get("Set-Cookie") is None
            assert hdrs.get("Vary") == "Origin, Authorization, Cookie"

            for method, path, expected in [
                ("GET", "/api/machines", 401),
                ("GET", "/api/machines?identity=1", 401),
                ("GET", "/api/state?native=1&messages=1", 401),
                ("GET", "/api/does-not-exist", 401),
                ("DELETE", "/api/machines/invite", 403),
            ]:
                st, hdrs, _ = host_a.tls_request(method, path)
                assert st == expected, (method, path, st)
                assert hdrs.get("X-Tot-Instance") is None and hdrs.get("Set-Cookie") is None

            # 3. CORS preflight over TLS.
            st, hdrs, _ = host_a.tls_request(
                "OPTIONS", "/api/events",
                headers={
                    "Origin": host_a.public,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "authorization, x-tot-instance",
                },
            )
            assert st == 204
            assert hdrs.get("Access-Control-Allow-Origin") == host_a.public
            assert hdrs.get("Access-Control-Expose-Headers") == "X-Tot-Instance"
            assert hdrs.get("Vary") == "Origin"
            assert hdrs.get("X-Tot-Instance") is None

            st, _, _ = host_a.tls_request(
                "OPTIONS", "/api/photos",
                headers={
                    "Origin": host_a.public,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization, content-type, x-tot-instance, x-tot-request, x-tot-file-name",
                },
            )
            assert st == 204

            for bad_opt in [
                {"Origin": "https://evil.invalid", "Access-Control-Request-Method": "GET"},
                {"Origin": host_a.public, "Access-Control-Request-Method": "DELETE"},
                {"Origin": host_a.public, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-evil"},
            ]:
                st, hdrs, _ = host_a.tls_request("OPTIONS", "/api/events", headers=bad_opt)
                assert st == 403 and hdrs.get("X-Tot-Instance") is None

            # 4. Browser pairing, cookie session, scope isolation, self-revocation, and re-pairing.
            def invite(host: HostFixture, access: str, label: str = "Fixture Host"):
                st, hdrs, data = host.local_request(
                    "POST", "/api/machines/invite",
                    {"origin": host.public, "access": access, "label": label},
                )
                assert st == 200 and hdrs.get("X-Tot-Instance") is not None, (st, data)
                return json.loads(data)

            read_inv = invite(host_a, "read")
            # Cross-instance invitation replay must fail.
            st, hdrs, _ = host_b.tls_request(
                "POST", "/pairing/exchange",
                {"code": read_inv["code"], "deviceLabel": "Wrong Host"},
                headers={"Origin": host_b.public, "X-Tot-Instance": instance_b},
            )
            assert st == 401 and hdrs.get("X-Tot-Instance") is None and hdrs.get("Set-Cookie") is None

            st, hdrs, data = host_a.tls_request(
                "POST", "/pairing/exchange",
                {"code": read_inv["code"], "deviceLabel": "Browser Read"},
                headers={"Origin": host_a.public, "X-Tot-Instance": instance_a},
            )
            assert st == 201, (st, data)
            assert hdrs.get("X-Tot-Instance") == instance_a
            browser_read = json.loads(data)
            expected_cookie = f"tot-device={browser_read['accessToken']}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=34560000"
            assert hdrs.get_all("Set-Cookie") == [expected_cookie]
            read_cookie = {"Cookie": f"theme=dark; tot-device={browser_read['accessToken']}", "Sec-Fetch-Site": "same-origin"}

            # One-time code cannot be reused.
            st, hdrs, _ = host_a.tls_request(
                "POST", "/pairing/exchange",
                {"code": read_inv["code"], "deviceLabel": "Replay"},
                headers={"Origin": host_a.public, "X-Tot-Instance": instance_a},
            )
            assert st == 401 and hdrs.get("Set-Cookie") is None and hdrs.get("X-Tot-Instance") is None

            st, hdrs, data = host_a.tls_request("GET", "/api/device-access", headers=read_cookie)
            assert st == 200 and json.loads(data) == {"requiresPairing": True, "paired": True}
            assert hdrs.get("Set-Cookie") is None and hdrs.get("X-Tot-Instance") is None

            # Verify read routes including /api/workbench/diff (route 73) and uniform X-Tot-Instance + Set-Cookie renewal.
            for path in [
                "/api/machines",
                "/api/state?native=1&messages=1",
                "/api/projects",
                "/api/profile/name",
                "/api/memory/facts",
                "/api/prompt-stash",
                "/api/environments",
                "/api/host-links",
                "/api/terminals",
                "/api/workbench/capabilities",
                f"/api/workbench/diff?projectId={project_a}&path=README.md",
            ]:
                st, hdrs, data = host_a.tls_request("GET", path, headers=read_cookie)
                assert st == 200, (path, st, data)
                assert hdrs.get("X-Tot-Instance") == instance_a, path
                assert len(hdrs.get_all("Set-Cookie") or []) == 1, path

            # Exercise the project routes with the same proxy and device credentials.
            icon = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
            (root / "repo-a" / "favicon.svg").write_bytes(icon)
            icon_path = f"/api/project-icon?projectId={project_a}"
            st, hdrs, data = host_a.tls_request("GET", icon_path, headers=read_cookie)
            assert st == 200 and data == icon and hdrs["X-Tot-Instance"] == instance_a
            assert hdrs["Vary"] == "Origin, Authorization, Cookie"
            cached = {**read_cookie, "If-None-Match": hdrs["ETag"]}
            st, hdrs, data = host_a.tls_request("GET", icon_path, headers=cached)
            assert st == 304 and not data and hdrs["X-Tot-Instance"] == instance_a
            assert hdrs["ETag"] == cached["If-None-Match"]
            st, hdrs, data = host_a.tls_request("GET", f"/api/workbench/brief?projectId={project_a}", headers=read_cookie)
            assert st == 200 and json.loads(data)["projectId"] == project_a

            # Read-only browser cannot mutate or access unknown routes/methods.
            for method, path, body in [
                ("POST", "/api/projects/preferences", {"projectId": project_a}),
                ("POST", "/api/projects/delete", {"projectId": project_a}),
                ("POST", "/api/projects/group", {}),
                ("POST", "/api/projects/import/disconnect", {}),
                ("POST", "/api/preferences", {"theme": "dark"}),
                ("POST", "/api/prompt-stash", {}),
                ("POST", "/api/machines/invite", {"origin": host_a.public, "access": "read"}),
                ("POST", "/api/environments/local", {"enabled": False}),
                ("DELETE", "/api/machines/invite", None),
                ("GET", "/api/nonexistent", None),
            ]:
                hdr = {**read_cookie}
                if method != "GET":
                    hdr.update({"Origin": host_a.public, "X-Tot-Request": "1"})
                st, hdrs, _ = host_a.tls_request(method, path, body, headers=hdr)
                assert st == 403, (method, path, st)
                assert hdrs.get("Set-Cookie") is None and hdrs.get("X-Tot-Instance") is None

            # Control browser self-revocation must NOT re-issue a revoked Set-Cookie.
            ctrl_inv = invite(host_a, "control")
            st, hdrs, data = host_a.tls_request(
                "POST", "/pairing/exchange",
                {"code": ctrl_inv["code"], "deviceLabel": "Browser Control"},
                headers={"Origin": host_a.public, "X-Tot-Instance": instance_a},
            )
            assert st == 201 and hdrs.get("X-Tot-Instance") == instance_a
            browser_ctrl = json.loads(data)
            ctrl_cookie = {
                "Cookie": f"tot-device={browser_ctrl['accessToken']}",
                "Origin": host_a.public,
                "X-Tot-Request": "1",
                "Sec-Fetch-Site": "same-origin",
            }
            st, hdrs, _ = host_a.tls_request("POST", "/api/preferences", {"theme": "dark"}, headers=ctrl_cookie)
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a and len(hdrs.get_all("Set-Cookie") or []) == 1

            st, hdrs, _ = host_a.tls_request(
                "POST", "/api/machines/revoke", {"deviceId": browser_ctrl["deviceId"]}, headers=ctrl_cookie
            )
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
            assert hdrs.get("Set-Cookie") is None, "revoked browser session must not renew Set-Cookie"
            st, hdrs, _ = host_a.tls_request("GET", "/api/machines", headers={"Cookie": ctrl_cookie["Cookie"]})
            assert st == 401 and hdrs.get("Set-Cookie") is None and hdrs.get("X-Tot-Instance") is None

            # Re-pairing a browser that still sends its revoked cookie succeeds and mints a fresh cookie.
            repair_inv = invite(host_a, "read")
            st, hdrs, data = host_a.tls_request(
                "POST", "/pairing/exchange",
                {"code": repair_inv["code"], "deviceLabel": "Browser Repaired"},
                headers={"Origin": host_a.public, "X-Tot-Instance": instance_a, "Cookie": ctrl_cookie["Cookie"]},
            )
            assert st == 201 and hdrs.get("X-Tot-Instance") == instance_a
            repaired = json.loads(data)
            assert hdrs.get_all("Set-Cookie") == [
                f"tot-device={repaired['accessToken']}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=34560000"
            ]
            repaired_cookie = {"Cookie": f"tot-device={repaired['accessToken']}", "Sec-Fetch-Site": "same-origin"}

            # 5. Native / Rune Bearer pairing & full API verification over TLS.
            def pair_native(host: HostFixture, access: str, device_label: str):
                inv = invite(host, access)
                parsed = parse_pairing_link(build_pairing_link(inv))
                st, hdrs, data = host.tls_request(
                    "POST", "/pairing/exchange",
                    {"code": parsed["code"], "deviceLabel": device_label},
                    headers={"Origin": parsed["origin"], "X-Tot-Instance": parsed["instanceId"]},
                )
                assert st == 201, (st, data)
                assert hdrs.get("X-Tot-Instance") == parsed["instanceId"]
                record = json.loads(data)
                assert record["endpoint"] == host.public and record["origin"] == host.public
                assert record["instanceId"] == parsed["instanceId"]
                assert record["revokedAt"] is None and record["expiresAt"] is None
                assert "read" in record["scopes"] and len(record["accessToken"]) == 43
                auth = {
                    "Origin": host.public,
                    "Authorization": f"Bearer {record['accessToken']}",
                    "X-Tot-Instance": parsed["instanceId"],
                }
                return record, auth

            rune_a, auth_a = pair_native(host_a, "control", "Rune Desktop A")
            rune_b, auth_b = pair_native(host_b, "control", "Rune Desktop B")

            # Startup verify_paired check (mirrors apps/rune/src/connection.rs).
            st, hdrs, data = host_a.tls_request("GET", "/api/machines", headers=auth_a)
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
            assert hdrs.get("Set-Cookie") is None
            view = json.loads(data)
            assert view["host"]["currentDeviceId"] == rune_a["deviceId"]
            assert view["host"]["canManageDevices"] is True and view["host"]["canManageHost"] is True
            assert "tokenHash" not in data.decode() and rune_a["accessToken"] not in data.decode()

            # Check routes that previously lacked X-Tot-Instance on Bearer requests.
            for method, path, body in [
                ("GET", "/api/prompt-stash", None),
                ("POST", "/api/prompt-stash", {}),
                ("GET", "/api/profile/name", None),
                ("POST", "/api/profile/name", {"name": "Host Alpha Remote"}),
                ("GET", "/api/memory/facts", None),
                ("GET", "/api/projects", None),
                ("POST", "/api/projects/preferences", {"projectId": project_a}),
                ("GET", f"/api/workbench/brief?projectId={project_a}", None),
                ("POST", "/api/preferences", {"theme": "light"}),
                ("GET", f"/api/workbench/diff?projectId={project_a}&path=README.md", None),
            ]:
                hdr = {**auth_a, **({"X-Tot-Request": "1"} if method == "POST" else {})}
                st, hdrs, data = host_a.tls_request(method, path, body, headers=hdr)
                assert st == 200, (method, path, st, data)
                assert hdrs.get("X-Tot-Instance") == instance_a, (method, path)
                assert hdrs.get("Set-Cookie") is None, (method, path)

            # Remote full-control Rune invites a 3rd read-only native device, which self-revokes via /pairing/revoke.
            st, hdrs, data = host_a.tls_request(
                "POST", "/api/machines/invite",
                {"origin": host_a.public, "label": "Phone", "access": "read"},
                headers={**auth_a, "X-Tot-Request": "1"},
            )
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
            phone_inv = json.loads(data)
            st, hdrs, data = host_a.tls_request(
                "POST", "/pairing/exchange",
                {"code": phone_inv["code"], "deviceLabel": "iPhone"},
                headers={"Origin": host_a.public, "X-Tot-Instance": instance_a},
            )
            assert st == 201 and hdrs.get("X-Tot-Instance") == instance_a
            phone = json.loads(data)
            phone_auth = {
                "Origin": host_a.public,
                "Authorization": f"Bearer {phone['accessToken']}",
                "X-Tot-Instance": instance_a,
            }
            st, hdrs, _ = host_a.tls_request("GET", "/api/profile/name", headers=phone_auth)
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
            st, hdrs, _ = host_a.tls_request("POST", "/api/preferences", {"theme": "dark"}, headers={**phone_auth, "X-Tot-Request": "1"})
            assert st == 403 and hdrs.get("X-Tot-Instance") is None
            st, hdrs, _ = host_a.tls_request("POST", "/pairing/revoke", {}, headers=phone_auth)
            assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
            st, hdrs, _ = host_a.tls_request("GET", "/api/profile/name", headers=phone_auth)
            assert st == 401 and hdrs.get("X-Tot-Instance") is None

            # 6. Cross-instance & cross-origin isolation (Host A vs Host B).
            st, _, data_a = host_a.tls_request("GET", "/api/profile/name", headers=auth_a)
            st2, _, data_b = host_b.tls_request("GET", "/api/profile/name", headers=auth_b)
            assert st == 200 and st2 == 200
            assert json.loads(data_a)["name"] == "Host Alpha Remote"
            assert json.loads(data_b)["name"] == "Host Beta"

            for bad_headers, expected in [
                ({**auth_a, "Origin": host_b.public}, 401),
                ({"Origin": host_b.public, "Authorization": auth_a["Authorization"], "X-Tot-Instance": instance_b}, 401),
                ({"Origin": host_a.public, "Authorization": auth_b["Authorization"], "X-Tot-Instance": instance_b}, 403),
                ({"Cookie": read_cookie["Cookie"], "Sec-Fetch-Site": "same-origin"}, 401),
            ]:
                st, hdrs, _ = host_b.tls_request("GET", "/api/profile/name", headers=bad_headers)
                assert st == expected and hdrs.get("X-Tot-Instance") is None, (bad_headers, st)

            # Explicit bearer/instance headers never fall back to a valid cookie.
            for conflict in [
                {**repaired_cookie, "Origin": host_a.public, "X-Tot-Instance": instance_a},
                {**repaired_cookie, "Origin": host_a.public, "X-Tot-Instance": instance_a, "Authorization": "Bearer invalid"},
            ]:
                st, hdrs, _ = host_a.tls_request("GET", "/api/machines", headers=conflict)
                assert st == 401 and hdrs.get("Set-Cookie") is None and hdrs.get("X-Tot-Instance") is None

            # Credential query parameters are rejected on HTTP and SSE without leaking X-Tot-Instance.
            for query in ["?token=x", "?secret=x", "?code=x", "?credential=x"]:
                st, hdrs, _ = host_a.tls_request("GET", "/api/machines" + query, headers=auth_a)
                assert st == 400 and hdrs.get("X-Tot-Instance") is None
                st, hdrs, _ = host_a.tls_request("GET", "/api/events" + query, headers=auth_a)
                assert st == 400 and hdrs.get("X-Tot-Instance") is None

            # 7. Concurrent authenticated SSE streams over real TLS (browser cookie + native bearer + scoped worker + Host B).
            browser_conn, browser_sse = host_a.tls_open("GET", "/api/events?chatUpdates=1&live=1", headers=repaired_cookie)
            general_conn, general_sse = host_a.tls_open("GET", "/api/events", headers={**auth_a, "Accept": "text/event-stream"})
            worker_conn, worker_sse = host_a.tls_open(
                "GET", "/api/agent?threadId=worker-a&updates=1&content=recent&delta=1&view=worker-progress",
                headers={**auth_a, "Accept": "text/event-stream"},
            )
            b_conn, b_sse = host_b.tls_open("GET", "/api/events?chatUpdates=1&live=1", headers={**auth_b, "Accept": "text/event-stream"})
            try:
                assert browser_sse.status == 200 and browser_sse.headers["Content-Type"] == "text/event-stream"
                assert browser_sse.headers["X-Tot-Instance"] == instance_a
                assert browser_sse.headers.get("Set-Cookie") is not None
                assert browser_sse.headers.get("Vary") == "Origin, Authorization, Cookie"
                assert read_sse_frame(browser_sse) == "data: ready\n"

                assert general_sse.status == 200 and general_sse.headers["X-Tot-Instance"] == instance_a
                assert general_sse.headers.get("Set-Cookie") is None
                assert general_sse.headers.get("Access-Control-Allow-Origin") == host_a.public
                initial_rev = json.loads(read_sse_frame(general_sse).removeprefix("data: "))["revision"]
                assert read_sse_event(general_sse, "agent-terminals") == {"terminals": [], "canStop": True}

                assert worker_sse.status == 200 and worker_sse.headers["X-Tot-Instance"] == instance_a
                assert worker_sse.headers.get("Set-Cookie") is None
                first_page = read_sse_event(worker_sse, "thread-history-v1")
                assert first_page["v"] == 1 and "initial worker reply" in str(first_page["page"])

                assert b_sse.status == 200 and b_sse.headers["X-Tot-Instance"] == instance_b
                assert read_sse_frame(b_sse) == "data: ready\n"

                # Push a live worker update in Host A's execution DB and verify unbuffered delivery over TLS.
                with closing(sqlite3.connect(host_a.root / "tot-dev.execution.sqlite")) as edb:
                    with edb:
                        edb.execute(
                            """INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,
                               ordinal,type,status,updated_at,payload_json) VALUES('item-2','worker-a',2,
                               'assistant_message','completed','now','{"text":"streamed over tls"}')"""
                        )
                patch = read_sse_event(worker_sse, "thread-history-v1")
                assert patch["base"] == first_page["sequence"] and "streamed over tls" in str(patch["items"])
                assert read_sse_event(general_sse, "change")["revision"] > initial_rev

                # Revoke Host A's browser device: drain any pre-revocation update, then verify prompt EOF.
                st, _, _ = host_a.local_request("POST", "/api/machines/revoke", {"deviceId": repaired["deviceId"]})
                assert st == 200
                assert_sse_closes(browser_sse)

                # Self-revoke Host A's Bearer device via /pairing/revoke: closes both Host A bearer streams; Host B stays live.
                st, hdrs, _ = host_a.tls_request("POST", "/pairing/revoke", {}, headers=auth_a)
                assert st == 200 and hdrs.get("X-Tot-Instance") == instance_a
                assert_sse_closes(general_sse)
                assert_sse_closes(worker_sse)

                # Host B remains completely isolated and keeps streaming.
                st, hdrs, _ = host_b.tls_request("GET", "/api/profile/name", headers=auth_b)
                assert st == 200 and hdrs.get("X-Tot-Instance") == instance_b
                # Revoking Host B's device cleanly terminates Host B's stream too.
                st, _, _ = host_b.local_request("POST", "/api/machines/revoke", {"deviceId": rune_b["deviceId"]})
                assert st == 200
                assert_sse_closes(b_sse)
            finally:
                for conn in (browser_conn, general_conn, worker_conn, b_conn):
                    try:
                        conn.close()
                    except OSError:
                        pass

            # 8. Exercise packaged release mode (TOT_HOST_RELEASE=1) with TOT_PUBLIC_ORIGIN over TLS.
            exercise_release_mode(binary, root / "packaged", ca_crt, srv_crt, srv_key)
        finally:
            host_a.close()
            host_b.close()
    print("Offline TLS proxy handoff, browser/native pairing, CORS, scope, multi-instance isolation and live streams passed")


if __name__ == "__main__":
    main()
