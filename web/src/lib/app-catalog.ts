import type { ExtensionKind, ProviderExtension } from "../../../src/shared/provider-plugins.ts";

export const categories = [
  "Productivity",
  "Communication",
  "Code",
  "Design",
  "Cloud & data",
  "Monitoring",
  "Skills",
  "Other",
] as const;
export type Category = (typeof categories)[number];

type Known = { name: string; description: string; category: Category; icon: string };

const known = (name: string, category: Category, icon: string, description: string): Known => ({
  name,
  category,
  icon,
  description,
});

/**
 * Descriptions and logos for apps that providers commonly list. This is presentation only: an app
 * appears in the catalog solely because the selected provider's native listing reported it.
 */
const knownApps: Record<string, Known> = {
  gmail: known("Gmail", "Communication", "gmail", "Read, search and draft email."),
  "google-drive": known("Google Drive", "Productivity", "googledrive", "Find and read your files."),
  "google-calendar": known(
    "Google Calendar",
    "Productivity",
    "googlecalendar",
    "Check schedules and events.",
  ),
  notion: known("Notion", "Productivity", "notion", "Search and edit pages and databases."),
  linear: known("Linear", "Productivity", "linear", "Track issues, projects and cycles."),
  asana: known("Asana", "Productivity", "asana", "Follow tasks and project plans."),
  trello: known("Trello", "Productivity", "trello", "Work with boards, lists and cards."),
  airtable: known("Airtable", "Productivity", "airtable", "Read and update bases and records."),
  atlassian: known("Atlassian", "Productivity", "atlassian", "Work across Jira and Confluence."),
  jira: known("Jira", "Productivity", "jira", "Search, create and update issues."),
  confluence: known("Confluence", "Productivity", "confluence", "Read and write team docs."),
  dropbox: known("Dropbox", "Productivity", "dropbox", "Browse and share stored files."),
  hubspot: known("HubSpot", "Productivity", "hubspot", "Look up contacts, deals and tickets."),
  slack: known("Slack", "Communication", "slack", "Read channels and send messages."),
  discord: known("Discord", "Communication", "discord", "Read servers and post messages."),
  zoom: known("Zoom", "Communication", "zoom", "Find meetings and recordings."),
  github: known("GitHub", "Code", "github", "Work with repositories, issues and pull requests."),
  gitlab: known("GitLab", "Code", "gitlab", "Work with projects, merge requests and pipelines."),
  bitbucket: known("Bitbucket", "Code", "bitbucket", "Browse repositories and pull requests."),
  figma: known("Figma", "Design", "figma", "Read designs and generate code from frames."),
  supabase: known(
    "Supabase",
    "Cloud & data",
    "supabase",
    "Access your Supabase projects and data.",
  ),
  firebase: known("Firebase", "Cloud & data", "firebase", "Build with Firebase services."),
  cloudflare: known(
    "Cloudflare",
    "Cloud & data",
    "cloudflare",
    "Build, test and deploy on Cloudflare.",
  ),
  vercel: known("Vercel", "Cloud & data", "vercel", "Inspect projects and deployments."),
  netlify: known("Netlify", "Cloud & data", "netlify", "Manage sites and deploys."),
  redis: known("Redis", "Cloud & data", "redis", "Redis development best practices."),
  postgres: known(
    "PostgreSQL",
    "Cloud & data",
    "postgresql",
    "Query and inspect a Postgres database.",
  ),
  postgresql: known(
    "PostgreSQL",
    "Cloud & data",
    "postgresql",
    "Query and inspect a Postgres database.",
  ),
  mongodb: known("MongoDB", "Cloud & data", "mongodb", "Explore collections and run queries."),
  prisma: known("Prisma", "Cloud & data", "prisma", "Manage schemas and migrations."),
  docker: known("Docker", "Cloud & data", "docker", "Work with containers and images."),
  stripe: known("Stripe", "Cloud & data", "stripe", "Read payments, customers and products."),
  shopify: known("Shopify", "Cloud & data", "shopify", "Work with stores, products and orders."),
  "google-cloud": known(
    "Google Cloud",
    "Cloud & data",
    "googlecloud",
    "Manage Google Cloud resources.",
  ),
  sentry: known("Sentry", "Monitoring", "sentry", "Investigate errors and performance."),
  datadog: known("Datadog", "Monitoring", "datadog", "Inspect and query logs, metrics and traces."),
  grafana: known("Grafana", "Monitoring", "grafana", "Query dashboards and data sources."),
  pagerduty: known("PagerDuty", "Monitoring", "pagerduty", "Check incidents and on-call."),
};

const aliases: Record<string, string> = {
  googledrive: "google-drive",
  drive: "google-drive",
  googlecalendar: "google-calendar",
  gcal: "google-calendar",
  googlecloud: "google-cloud",
  gcp: "google-cloud",
  "github-mcp": "github",
  "atlassian-rovo": "atlassian",
  "linear-server": "linear",
  "sentry-mcp": "sentry",
};

/** `owner/name@marketplace`, `npm:name@1.0.0` and `name-mcp` all name one app. */
export function appSlug(id: string) {
  const base = id
    .trim()
    .toLowerCase()
    .replace(/^npm:/, "")
    .replace(/^@/, "")
    .replace(/@.*$/, "")
    .replace(/^.*\//, "")
    .replace(/(^|[-_.])(mcp|plugin|server)(?=$|[-_.])/g, "")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  return aliases[base] ?? base;
}

const titleCase = (slug: string) =>
  slug
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");

const marketplaceOf = (id: string) => id.replace(/^npm:/, "").match(/[^/@]@([^@]+)$/)?.[1] ?? null;

export type CatalogApp = {
  key: string;
  entry: ProviderExtension;
  name: string;
  description: string;
  category: Category;
  /** A key into the vendored brand marks, or null for a monogram. */
  icon: string | null;
  nativeIcon: string | null;
  recognized: boolean;
  /** Native opaque identifiers are kept for actions, never presented as app names. */
  unnamed: boolean;
};

const kindNoun: Record<ExtensionKind, string> = {
  app: "Connected app",
  plugin: "Plugin",
  mcp: "MCP server",
  skill: "Skill",
};

/** The provider's own category, mapped onto Tot's filters. */
function providerCategory(value: string | undefined): Category | null {
  const name = value?.trim().toLowerCase() ?? "";
  if (!name) return null;
  if (/productiv|business|finance|education|writing|documents/.test(name)) return "Productivity";
  if (/communicat|social|messag|mail|chat/.test(name)) return "Communication";
  if (/develop|code|coding|engineer/.test(name)) return "Code";
  if (/design|creativ|media|photo|video/.test(name)) return "Design";
  if (/data|cloud|analytic|database|storage/.test(name)) return "Cloud & data";
  if (/monitor|observab|security|ops/.test(name)) return "Monitoring";
  return "Other";
}

export function describeApp(entry: ProviderExtension, index: number): CatalogApp {
  const slug = appSlug(entry.id);
  const match =
    entry.kind === "skill"
      ? undefined
      : (knownApps[slug] ??
        (entry.kind === "app" && entry.name
          ? knownApps[appSlug(entry.name.replace(/\s+/g, "-"))]
          : undefined));
  const marketplace = marketplaceOf(entry.id);
  const unnamed = /^app-[0-9a-f]{16,}$/i.test(appSlug(entry.name || entry.id));
  const fallback =
    entry.kind === "skill"
      ? "Instructions this provider can use."
      : `${kindNoun[entry.kind]}${marketplace ? ` from ${marketplace}` : ""}.`;
  return {
    key: `${entry.kind}-${entry.scope}-${entry.id}-${index}`,
    entry,
    // A provider name that is only the raw id ("github") reads worse than the known name ("GitHub").
    name: unnamed
      ? "Unnamed app"
      : ((entry.name && !(match && /^[a-z0-9._-]+$/.test(entry.name)) ? entry.name : undefined) ??
        match?.name ??
        (titleCase(slug) || entry.id)),
    description:
      entry.description ??
      match?.description ??
      (unnamed
        ? "The provider has not supplied a display name"
        : entry.developer
          ? `By ${entry.developer}`
          : fallback),
    category:
      match?.category ??
      providerCategory(entry.category) ??
      (entry.kind === "skill" ? "Skills" : "Other"),
    icon: match?.icon || null,
    nativeIcon: entry.icon ?? null,
    recognized: Boolean(match),
    unnamed,
  };
}

export const isAdded = (entry: ProviderExtension) => entry.state !== "available";

/** Retain browse results while replacing installed state with the provider's latest observation. */
export function reconcileCatalog(catalog: ProviderExtension[], installed: ProviderExtension[]) {
  const key = (entry: ProviderExtension) => `${entry.kind}:${entry.scope}:${entry.id}`;
  const observed = new Set(installed.map(key));
  return [...catalog.filter((entry) => !isAdded(entry) && !observed.has(key(entry))), ...installed];
}

export type CatalogFilter = { query: string; category: "all" | "added" | Category };

export function filterApps(apps: CatalogApp[], { query, category }: CatalogFilter) {
  const needle = query.trim().toLowerCase();
  return apps.filter(
    (app) =>
      (category === "all" ||
        (category === "added" ? isAdded(app.entry) : app.category === category)) &&
      (!needle ||
        app.name.toLowerCase().includes(needle) ||
        app.entry.id.toLowerCase().includes(needle) ||
        app.description.toLowerCase().includes(needle) ||
        app.category.toLowerCase().includes(needle)),
  );
}

export function groupApps(apps: CatalogApp[]) {
  return categories
    .map((category) => ({
      category,
      apps: apps
        .filter((app) => app.category === category)
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.apps.length > 0);
}
