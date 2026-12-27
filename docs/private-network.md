# Tot's private host connection

One computer hosts Tot's conversation, provider sessions, projects and work. Other desktops, phones and browsers connect to that host and control the same Tot. Connecting as a client does not grant Tot permission to execute work on that computer. Additional execution computers retain their separate registration and authorization; this change does not add automatic execution on clients.

## Built-in Tailscale

In **Settings → Host & devices**, on the hosting computer, select **Built into Tot**, choose a device name and turn on **Private connection**. Follow the displayed Tailscale sign-in link. If the tailnet requires device approval or HTTPS setup, Tot offers the corresponding admin page. The address is reported by Tailscale, for example `https://tot-studio.example-tailnet.ts.net`; Tot never invents an address before the listener and initial certificate are ready. Duplicate names may receive a suffix from Tailscale.

Tot is a separate tailnet device. Its persistent identity lives under the host's data directory in `tailnet/` and survives host restarts and artifact updates. Turning the connection off closes the listener but keeps its sign-in. The host needs no system Tailscale installation or administrator networking configuration. Other devices still need Tailscale connected to a network allowed to reach this host.

Create a Tot pairing link after the private address is ready. Tailnet connectivity does not replace Tot's paired-device authorization, device scopes or revocation. Network management and sign-in details remain local to the host. There is no public listener or Funnel. HTTPS certificates use Tailscale's certificate support; enabling HTTPS publishes the certificate name in certificate-transparency logs. Embedded networking connects to Tailscale coordination/relay services and uses Tailscale's default diagnostic logging behavior.

**Computer’s Tailscale** keeps the existing Serve mode and its default port 8443. Existing saved listeners and `TOT_PUBLIC_ORIGIN` overrides retain their behavior. Switching modes or renaming a device is explicit: turn off the old listener first, then pair clients with the new address. Existing device credentials are bound to their original endpoint and are not silently transferred.

The settings show starting, sign-in required, device approval required, HTTPS setup required, connecting, ready or failure. Tot retries transient certificate failures and up to three unexpected helper exits. A persistent error can be retried by turning the connection off and on. Tailscale handles underlying network reconnection. Provider API disconnects remain a separate connection path.

## Share a Mac as an iOS simulator host

In **Simulator → Setup**, enter the Mac's Tailscale hostname and macOS short username. This does not require an SSH alias. If an alias already works on the hosting computer, choose the alias option instead.

The machine running Tot's host service makes the outgoing connection. It needs a working route to the Mac and non-interactive SSH access to the Mac user. On macOS, set up Xcode and enable Remote Login for that user. For ordinary SSH over the tailnet, trust the Mac's host key and authorize the Tot host's SSH public key on the Mac. Use a trusted terminal on the host to verify the connection once. Tot does not ask clients for private keys or bypass SSH authentication. A Tot desktop pairing alone does not configure macOS Remote Login.

Once **Test & connect** succeeds, the simulator host is saved in Tot and is reusable from clients connected to that same Tot host. If needed, choose **Install iOS runtime** once. Tot shows the setup phase reported by the host, but does not estimate Xcode's download percentage. The Mac must be awake and reachable when using its simulator.

## Implementation and checks

`network/tailnet` is a small Go helper using pinned Tailscale `tsnet`. The host starts it only after explicit enablement, or restores a previously enabled configuration. Its stdin lifetime is bound to Tot. It serves HTTPS only inside the tailnet and forwards HTTP, streaming responses and duplex upgrades to Tot's loopback listener. The proxy discards spoofed forwarding/identity headers and records the real incoming address so remote requests cannot become local host-management requests.

Development builds use the computer’s Tailscale by default and skip Go. To keep using a separate Tot identity in development, run `TOT_BUILD_TAILNET=1 vp run start` or `TOT_BUILD_TAILNET=1 vp run desktop:dev`. If the helper is absent, an existing built-in connection stays unavailable until you supply it again. Tot does not transfer that identity to the computer’s Tailscale.

Packaged hosts include `resources/bin/tot-tailnet` and third-party notices when Go is available. Distribution workflows install Go 1.27.3. Modules and checksums are locked. To build the helper once and reuse it in development, run

```
scripts/tot tailnet "$PWD/out/tot-tailnet"
TOT_TAILNET_BINARY="$PWD/out/tot-tailnet" vp run start
```

Focused checks: Go proxy forwarding/stream/upgrade tests, Node helper lifecycle/status tests, the isolated real-host HTTP setup test, and paired-device authorization/revocation tests. These use loopback fixtures and do not join a tailnet. Real Tailscale sign-in, two-device access and physical Mac acceptance still require an explicitly enabled installed host. No live network configuration or installed artifact is changed by source development.

References: [Rex built-in remote access](https://www.superlogical.com/rex/docs/linux/remote-access), [Tailscale tsnet](https://tailscale.com/docs/features/tsnet), [MagicDNS](https://tailscale.com/docs/features/magicdns), [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https).
