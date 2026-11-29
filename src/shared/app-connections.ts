export type AppCategory = "Popular" | "Developer tools" | "Productivity";
export type AppPreset = {
  id: string;
  name: string;
  description: string;
  category: AppCategory;
  icon: string | null;
  url: string;
  ownApp?: boolean;
};

// Direct connection endpoints come from the vendors listed in docs/app-connections.md.
// A preset is discovery information, never evidence of a usable connection.
export const appPresets: AppPreset[] = [
  {
    id: "linear",
    name: "Linear",
    description: "Search Linear issues and work with projects.",
    category: "Popular",
    icon: "linear",
    url: "https://mcp.linear.app/mcp",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search your Notion workspace and update its pages.",
    category: "Popular",
    icon: "notion",
    url: "https://mcp.notion.com/mcp",
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "Inspect schemas, run queries and read Supabase project logs.",
    category: "Popular",
    icon: "supabase",
    url: "https://mcp.supabase.com/mcp",
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Look up Vercel deployments and get build logs.",
    category: "Popular",
    icon: "vercel",
    url: "https://mcp.vercel.com/",
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Look up Stripe customers, invoices and payments.",
    category: "Popular",
    icon: "stripe",
    url: "https://mcp.stripe.com/",
  },
  {
    id: "slack",
    name: "Slack",
    description: "Search Slack messages and threads. Connect through your own Slack app.",
    category: "Productivity",
    icon: "slack",
    url: "https://mcp.slack.com/mcp",
    ownApp: true,
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Search across Jira and Confluence.",
    category: "Productivity",
    icon: "atlassian",
    url: "https://mcp.atlassian.com/v2/mcp",
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Find Sentry issues and read error details.",
    category: "Developer tools",
    icon: "sentry",
    url: "https://mcp.sentry.dev/mcp",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    description: "Manage Workers bindings for KV, R2 and D1.",
    category: "Developer tools",
    icon: "cloudflare",
    url: "https://bindings.mcp.cloudflare.com/mcp",
  },
  {
    id: "netlify",
    name: "Netlify",
    description: "Work with Netlify projects and inspect deploys.",
    category: "Developer tools",
    icon: "netlify",
    url: "https://mcp.netlify.com/mcp",
  },
];

export type AppSession = {
  environmentId: string;
  threadId: string;
  providerInstanceId: string;
  title: string;
  supported: boolean;
  reason: string;
};
export const sessionKey = (
  session: Pick<AppSession, "environmentId" | "threadId" | "providerInstanceId">,
) => JSON.stringify([session.environmentId, session.threadId, session.providerInstanceId]);

export type AppConnectionView = {
  id: string;
  presetId: string | null;
  name: string;
  url: string;
  status: "disconnected" | "checking" | "needs-sign-in" | "connected" | "unavailable";
  detail: string;
  toolCount: number;
  checkedAt: number | null;
  grants: string[];
};
export type AppConnectionsView = {
  connections: AppConnectionView[];
  presets: AppPreset[];
  sessions: AppSession[];
  sessionError: string | null;
  callbackUrl: string;
};
