import { networkInterfaces } from "node:os";
import { isIPv4 } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRecord } from "./shared/json.ts";

const exec = promisify(execFile);
async function tailscale(args: string[]) {
  try {
    return (await exec("tailscale", args, { timeout: 10000, maxBuffer: 1024 * 1024 })).stdout;
  } catch (error) {
    const missing = isRecord(error) && error.code === "ENOENT";
    throw new Error(
      missing
        ? "Install Tailscale on this host, sign in, then refresh."
        : "Tailscale could not complete setup. Check that it is running, HTTPS is enabled for your tailnet, and this account can use Tailscale Serve.",
    );
  }
}
type ServeConfig = {
  TCP?: Record<string, unknown>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};
export type PreviewRoute = { target: URL; url: string; selfSignedUpstream?: true };

export function previewRoutes(dnsName: string, config: ServeConfig, ipv4?: string) {
  const ports = new Set(Object.keys(config.TCP ?? {}));
  const routes: PreviewRoute[] = [];
  for (const [address, site] of Object.entries(config.Web ?? {})) {
    const port = address.slice(dnsName.length + 1);
    if (!address.startsWith(`${dnsName}:`) || !/^\d{1,5}$/.test(port)) continue;
    ports.add(port);
    if (config.AllowFunnel?.[address] || Number(port) < 1 || Number(port) > 65535) continue;
    const listener = config.TCP?.[port];
    if (!isRecord(listener)) continue;
    const protocol = listener.HTTPS === true ? "https" : listener.HTTP === true ? "http" : null;
    if (!protocol) continue;
    for (const [mount, handler] of Object.entries(site.Handlers ?? {})) {
      if (!mount.startsWith("/") || !handler.Proxy) continue;
      const target = URL.parse(handler.Proxy.replace(/^https\+insecure:/, "https:"));
      if (
        !target ||
        !["http:", "https:"].includes(target.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
        target.username ||
        target.password
      )
        continue;
      const url = new URL(`${protocol}://${address}`);
      url.pathname = mount;
      routes.push({
        target,
        url: url.href,
        ...(handler.Proxy.startsWith("https+insecure:") ? { selfSignedUpstream: true } : {}),
      });
    }
  }
  return { dnsName, routes, ports, ipv4 };
}
export type PrivateNetworkStatus = {
  mode?: "system" | "embedded";
  state?: import("./builtin-tailnet.ts").TailnetState;
  hostname?: string;
  authUrl?: string | null;
  available: boolean;
  address: string | null;
  port: number;
  enabled: boolean;
  error: string | null;
};

/** Same status/Serve commands as T3's packages/tailscale; never enables Funnel. */
export class PrivateNetwork {
  localOrigin: string;
  constructor(localOrigin: string) {
    this.localOrigin = localOrigin;
  }

  private async readServeConfig() {
    const [rawStatus, rawServe] = await Promise.all([
      tailscale(["status", "--json"]),
      tailscale(["serve", "status", "--json"]),
    ]);
    const status = JSON.parse(rawStatus);
    const dnsName =
      typeof status.Self?.DNSName === "string" ? status.Self.DNSName.replace(/\.$/, "") : "";
    if (status.BackendState !== "Running" || !/^[a-z0-9.-]+\.ts\.net$/i.test(dnsName))
      throw new Error("Sign in to Tailscale on this host and enable MagicDNS, then refresh.");
    const config = JSON.parse(rawServe) as ServeConfig | null;
    const ips: unknown = status.Self?.TailscaleIPs;
    const ipv4 = Array.isArray(ips) ? ips.find((ip): ip is string => typeof ip === "string" && isIPv4(ip)) : undefined;
    return { dnsName: dnsName.toLowerCase(), config: config ?? {}, ipv4 };
  }

  async previewRoutes() {
    try {
      const { dnsName, config, ipv4 } = await this.readServeConfig();
      return previewRoutes(dnsName, config, ipv4);
    } catch {
      return null;
    }
  }

  /** Bind only a kernel-owned Tailscale address on a host already configured for private Tot access. */
  async previewListener(privateAccessEnabled: boolean) {
    const network = await this.previewRoutes();
    if (!network?.ipv4 || (!privateAccessEnabled && !network.routes.some(
      (route) => route.target.origin === this.localOrigin && route.target.pathname === "/",
    ))) return null;
    return Object.values(networkInterfaces()).some((rows) =>
      rows?.some((row) => !row.internal && row.address === network.ipv4),
    ) ? { ip: network.ipv4, hostname: network.dnsName, reservedPorts: network.ports } : null;
  }

  private async inspect(port: number) {
    const { dnsName, config } = await this.readServeConfig();
    const key = `${dnsName}:${port}`;
    const handlers = config.Web?.[key]?.Handlers;
    const proxy = handlers?.["/"]?.Proxy;
    const ownsPort = Boolean(
      handlers &&
      (proxy === this.localOrigin || proxy === `${this.localOrigin}/`) &&
      Object.keys(handlers).length === 1 &&
      !config.AllowFunnel?.[key],
    );
    return {
      config,
      ownsPort,
      address: `https://${dnsName}${port === 443 ? "" : `:${port}`}`,
    };
  }

  async status(port = 8443): Promise<PrivateNetworkStatus> {
    try {
      const result = await this.inspect(port);
      return {
        available: true,
        address: result.address,
        port,
        enabled: !!result.ownsPort,
        error: null,
      };
    } catch (error) {
      return {
        available: false,
        address: null,
        port,
        enabled: false,
        error: error instanceof Error ? error.message : "Tailscale is unavailable.",
      };
    }
  }

  async configure(enabled: boolean, port: number) {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("Choose a port from 1 to 65535.");
    const before = await this.inspect(port);
    if (
      !before.ownsPort &&
      (before.config.TCP?.[String(port)] ||
        before.config.Web?.[new URL(before.address).host + (port === 443 ? ":443" : "")])
    )
      throw new Error("Another app uses this Tailscale port. Choose a different port for Tot.");
    if (!enabled && !before.ownsPort) throw new Error("Tot does not own this Tailscale listener.");
    if (!!before.ownsPort === enabled) return before.address;
    await tailscale(
      enabled
        ? ["serve", "--bg", `--https=${port}`, this.localOrigin]
        : ["serve", `--https=${port}`, "off"],
    );
    const after = await this.inspect(port);
    if (!!after.ownsPort !== enabled)
      throw new Error(
        "Tailscale did not confirm the requested listener. Refresh before trying again.",
      );
    return after.address;
  }
}
