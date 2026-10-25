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

// Catalog endpoints adapted from Synara ac736cc. See vendor/synara/LICENSE.
// A preset is discovery information, never evidence of a usable connection.
export const appPresets: AppPreset[] = [
  {
    id: "linear",
    name: "Linear",
    description: "Find issues, plan projects and update your team.",
    category: "Popular",
    icon: "linear",
    url: "https://mcp.linear.app/mcp",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Find and work with pages and databases.",
    category: "Popular",
    icon: "notion",
    url: "https://mcp.notion.com/mcp",
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "Explore databases and manage your projects.",
    category: "Popular",
    icon: "supabase",
    url: "https://mcp.supabase.com/mcp",
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Inspect projects, deployments and logs.",
    category: "Popular",
    icon: "vercel",
    url: "https://mcp.vercel.com/",
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Work with customers, payments and documentation.",
    category: "Popular",
    icon: "stripe",
    url: "https://mcp.stripe.com/",
  },
  {
    id: "slack",
    name: "Slack",
    description: "Search and work in your workspace. Requires your own OAuth app.",
    category: "Productivity",
    icon: "slack",
    url: "https://mcp.slack.com/mcp",
    ownApp: true,
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Find Jira issues and Confluence pages.",
    category: "Productivity",
    icon: "atlassian",
    url: "https://mcp.atlassian.com/v1/mcp",
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Investigate errors, issues and releases.",
    category: "Developer tools",
    icon: "sentry",
    url: "https://mcp.sentry.dev/mcp",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    description: "Work with Workers, KV, R2 and D1.",
    category: "Developer tools",
    icon: "cloudflare",
    url: "https://bindings.mcp.cloudflare.com/mcp",
  },
  {
    id: "netlify",
    name: "Netlify",
    description: "Inspect and manage your sites and deployments.",
    category: "Developer tools",
    icon: "netlify",
    url: "https://netlify-mcp.netlify.app/mcp",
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
