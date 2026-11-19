// League team names and artwork come from the same league's public membership.
type Member = { metadata?: { team_name?: string; avatar?: string }; avatar?: string };
const cache = new Map<string, { until: number; result: Promise<Record<string, string>> }>();

function image(value?: string) {
  if (typeof value !== "string") return;
  if (/^[a-f0-9]{32}$/i.test(value)) return `https://sleepercdn.com/avatars/thumbs/${value}`;
  if (value.length > 2048) return;
  const url = URL.parse(value);
  if (url?.protocol === "https:" && !url.username && !url.password) return value;
}

export async function sleeperAvatars(league: string) {
  if (!/^\d{10,22}$/.test(league)) return {};
  const cached = cache.get(league);
  if (cached && cached.until > Date.now()) return cached.result;
  const result = (async () => {
    const response = await fetch(`https://api.sleeper.app/v1/league/${league}/users`, {
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error("Sleeper league unavailable");
    const members: Member[] = await response.json();
    const teams = new Map<string, string | undefined>();
    for (const member of members) {
      const name = member?.metadata?.team_name?.trim();
      if (name)
        teams.set(
          name,
          teams.has(name) ? undefined : (image(member.metadata?.avatar) ?? image(member.avatar)),
        );
    }
    return Object.fromEntries([...teams].filter((entry): entry is [string, string] => !!entry[1]));
  })().catch(() => {
    cache.delete(league);
    return {};
  });
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(league, { until: Date.now() + 30 * 60_000, result });
  return result;
}
