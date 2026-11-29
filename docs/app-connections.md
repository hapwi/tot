# Apps & connections

Unreleased source feature. It requires matching Tot host and bundled backend source. No running installation is changed by this implementation.

Settings → Apps & connections separates shared Connections from Provider plugins. The latter retains the existing native discovery, exact-change review and install controls. Native registration alone never becomes a connected shared service.

Connections list saved services separately from available presets. Connect validates MCP initialization and the tool catalog. A 401 uses the pinned MCP SDK's OAuth discovery, registration, PKCE, issuer checks and token exchange. An OAuth app can be supplied when a vendor requires a registered client. Presets are starting addresses, not vendor compatibility guarantees.

The callback uses the same approved Tot origin that initiated setup. Its landing page clears the callback query and submits from that origin, so a paired remote browser can use its existing strict same-site cookie. The host checks the initiating device, exact redirect origin, single-use state, generation and ten-minute expiry. Devices need full Tot control for setup and grants. A callback from another device, revoked device or old attempt cannot connect the service. A different default browser without the paired cookie must return to the paired browser and reconnect.

Credentials stay in a private entry in Tot's existing host database, which is created with mode 0600. Public views contain only connection metadata, validation state and grant identifiers. Provider configuration files are not changed. Outbound HTTPS resolves and pins public DNS answers, rejects private addresses and redirects, and bounds request/response sizes and timeouts. Only public HTTPS on port 443 is supported. Custom local servers, bearer-key setup, resources, prompts, sampling and vendor elicitation are not supported by this shared connection flow.

After connecting, explicitly allow each exact conversation and provider instance. Grants include the Tot environment and thread. New threads, child agents, private coordination and other providers inherit no grant. The verified transport allowlist covers Codex, Claude Agent and OpenCode. Other providers stay unavailable for shared tools and retain their native plugin controls. Implementation and fixture checks did not launch any of these providers.

The main conversation uses its existing signed gateway. The bundled project-session patch routes through a broker that retains the original native credential and forwards native tools unchanged. Shared calls require that credential, the signed runtime provider session, the exact active provider thread and a live run. Shared tools keep the provider's normal approval policy. Disconnect and grant removal are checked again before calls; an external operation already accepted by a vendor cannot be undone.

Reconnect revalidates the service and clears prior grants. Disconnect deletes locally held credentials and grants and aborts pending local requests. It does not revoke the vendor's account consent. OAuth refresh happens when needed; rejected refresh requires sign-in again. Existing provider processes can cache their tool catalog. Tot does not restart them automatically. Start a fresh provider session if a newly granted connection is missing. Cached tools reject calls after disconnection.

The presets use the vendors' published MCP endpoints. New Atlassian connections use v2, and new Netlify connections use its current host. Tot leaves saved URLs, sign-ins and grants unchanged. If a vendor retires a saved endpoint, add its current preset and authorize the new connection.

| Preset | Vendor setup |
| --- | --- |
| Atlassian | [Atlassian MCP v2](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2/) |
| Cloudflare | [Workers Bindings MCP](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/) |
| Linear | [Linear MCP](https://linear.app/docs/mcp) |
| Netlify | [Netlify remote MCP](https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/#connect-to-netlifys-remote-mcp-server) |
| Notion | [Notion MCP](https://developers.notion.com/guides/mcp/get-started-with-mcp) |
| Sentry | [Sentry MCP](https://blog.sentry.io/smarter-debugging-sentry-mcp-cursor/) |
| Slack | [Slack MCP and app registration](https://docs.slack.dev/ai/slack-mcp-server) |
| Stripe | [Stripe MCP](https://docs.stripe.com/mcp) |
| Supabase | [Supabase remote MCP](https://supabase.com/blog/remote-mcp-server) |
| Vercel | [Vercel MCP](https://vercel.com/docs/agent-resources/vercel-mcp) |

The catalog was adapted with [Synara's connector catalog](https://github.com/Emanuele-web04/synara/blob/ac736ccf4df532afbdb5b058fd327c85caed0834/packages/shared/src/mcpConnectors.ts) as a reference. Tot retains the [original Synara MIT notice](../public/assets/Synara-LICENSE.txt). Brand marks are Simple Icons CC0 artwork and remain their owners' trademarks.

Focused fixture coverage runs with `node --test test/app-connections.test.ts test/app-connection-gateway.test.ts test/app-catalog.test.ts`. It covers validated state, exact grants, native-tool preservation, unsupported providers, cancelled/expired/replaced sign-ins, issuer/device/origin checks, refresh failure, disconnection races, catalog grouping and zero-fuzz backend patch application. These checks do not establish live vendor authentication or desktop/mobile visual acceptance.
