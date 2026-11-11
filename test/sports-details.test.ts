import test from "node:test";
import assert from "node:assert/strict";
import { SportsDetails } from "../src/sports-details.ts";

const card = { type: "score", league: "NBA", status: "final", teams: [
  { name: "Boston Celtics", score: 123 }, { name: "Philadelphia 76ers", score: 101 },
], source: { label: "Saved page", url: "https://www.landofbasketball.com/box_scores/2026/1110BOSPHI.htm" } };
const team = (id: string, displayName: string, score: string) => ({ team: { id, displayName, abbreviation: id }, score });
const event = { id: "401909961", competitions: [{ date: "2026-11-11T01:00:00Z", status: { type: { completed: true } }, competitors: [team("BOS", "Boston Celtics", "123"), team("PHI", "Philadelphia 76ers", "101")] }] };
const data = () => ({ header: structuredClone(event), boxscore: { players: ["BOS", "PHI"].map(id => ({ team: { id }, statistics: [{ labels: ["MIN", "PTS"], athletes: [
  { athlete: { displayName: `${id} player` }, stats: ["30", "20"], starter: true },
  { athlete: { displayName: `${id} reserve` }, stats: [], didNotPlay: true },
], totals: ["", id === "BOS" ? "123" : "101"] }] })) } });
function reader(summary = data(), events = [event]) {
  const urls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input); urls.push(url);
    assert.ok(url.startsWith("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/"));
    return Response.json(url.includes("/scoreboard?") ? { events } : summary);
  }) as typeof fetch;
  return { sports: new SportsDetails(fetcher, () => Date.parse("2026-11-11T05:00:00Z")), urls };
}
test("saved source hints identify the game; both teams, totals and DNP remain in the card", async () => {
  const { sports, urls } = reader();
  const result = await sports.load(card, "America/Phoenix");
  assert.equal(result.card.date, "2026-11-10");
  assert.equal(result.card.source.label, "ESPN");
  assert.equal(result.card.boxScore?.expanded, true);
  assert.deepEqual(result.card.boxScore?.teams.map(t => t.players.length), [2, 2]);
  assert.deepEqual(result.card.boxScore?.teams[0].totals, ["–", "123"]);
  assert.deepEqual(result.card.boxScore?.teams[1].players[1].values, ["DNP", "–"]);
  assert.equal(result.corrected, false);
  await sports.load(card, "America/Phoenix"); assert.equal(urls.length, 2, "bounded cache avoids duplicate feed reads");
  const corrected = await sports.load({ ...card, teams: card.teams.map(t => ({ ...t, score: 0 })) }, "America/Phoenix");
  assert.equal(corrected.corrected, true, "a different saved score cannot inherit cached correction status");
});
test("wrong teams, dates and ambiguous games never attach unrelated player statistics", async () => {
  const other = data(); other.header.competitions[0].competitors[0].team.displayName = "Other team";
  await assert.rejects(reader(other).sports.load(card), /different teams/);
  const wrongDate = data(); wrongDate.header.competitions[0].date = "2026-11-18T01:00:00Z";
  await assert.rejects(reader(wrongDate).sports.load(card), /different date/);
  await assert.rejects(reader(data(), [event, { ...event, id: "401909962" }]).sports.load(card), /No unique game/);
  await assert.rejects(reader().sports.load({ ...card, date: "2026-11-09" }), /disagrees/);
});
test("untrusted source URLs are never fetched; missing or incomplete player data stays unavailable", async () => {
  const r = reader();
  await assert.rejects(r.sports.load({ ...card, source: { label: "Other", url: "https://127.0.0.1/private" } }), /no game date/);
  assert.equal(r.urls.length, 0);
  await r.sports.load({ ...card, date: "2026-11-10", source: { label: "Other accurate source", url: "https://example.com/game" } });
  assert.equal(r.urls.length, 2);
  const incomplete = data(); incomplete.boxscore.players[0].statistics[0].athletes[0].stats = ["30"];
  await assert.rejects(reader(incomplete).sports.load(card), /incomplete/);
  const oneTeam = data(); oneTeam.boxscore.players.pop();
  await assert.rejects(reader(oneTeam).sports.load(card), /both teams/);
});
test("official event identifiers skip lookup and multiple sport statistic groups are preserved", async () => {
  const summary = data();
  for (const t of summary.boxscore.players) t.statistics.push({ ...structuredClone(t.statistics[0]), ...{ name: "additional", displayName: "Additional stats" } });
  const { sports, urls } = reader(summary);
  const result = await sports.load({ ...card, source: { label: "ESPN", url: "https://www.espn.com/nba/boxscore/_/gameId/401909961" } }, "America/Phoenix");
  assert.equal(urls.length, 1);
  assert.equal(result.card.boxScore?.groups?.[0].title, "Additional stats");
  assert.equal(result.card.boxScore?.groups?.[0].teams.length, 2);
});
test("oversized and unreadable feeds fail without rendering partial data", async () => {
  for (const response of [new Response("not-json"), new Response("{}", { headers: { "content-length": "5000000" } })]) {
    const sports = new SportsDetails((async () => response) as typeof fetch);
    await assert.rejects(sports.load(card), /unreadable|data limit/);
  }
});

test("hockey retains all 21 skater columns plus forwards, defense and goalies for both teams", async () => {
  const summary = data();
  const columns = ["BS", "HT", "TK", "+/-", "TOI", "PPTOI", "SHTOI", "ESTOI", "SHFT", "G", "YTDG", "A", "S", "SM", "SOG", "FW", "FL", "FO%", "GV", "PN", "PIM"];
  for (const t of summary.boxscore.players) t.statistics = ["forwards", "defenses", "skaters", "goalies"].map(name => ({
    name, labels: name === "goalies" ? ["GA", "SA", "SV", "SV%"] : columns,
    athletes: name === "skaters" ? [] : [{ athlete: { displayName: `${t.team.id} ${name} player` }, stats: Array(name === "goalies" ? 4 : 21).fill("1"), starter: true }],
    totals: Array(name === "goalies" ? 4 : 21).fill("1"),
  }));
  const result = await reader(summary).sports.load(card);
  const box = result.card.boxScore!;
  assert.equal(box.title, "Forwards");
  assert.equal(box.columns.length, 21);
  assert.deepEqual(box.groups?.map(section => section.title), ["Defense", "Goalies"]);
  for (const section of [box, ...box.groups!]) assert.deepEqual(section.teams.map(t => t.players.length), [1, 1]);
});

test("oversized sections are reported explicitly instead of silently dropping skaters", async () => {
  const summary = data();
  for (const t of summary.boxscore.players) {
    t.statistics[0].labels = Array(33).fill("STAT");
    t.statistics[0].athletes[0].stats = Array(33).fill("1");
  }
  await assert.rejects(reader(summary).sports.load(card), /represented completely/);
});

test("baseball type-only groups preserve pitching as well as batting", async () => {
  const summary = data();
  for (const t of summary.boxscore.players) t.statistics = [
    { ...structuredClone(t.statistics[0]), ...{ type: "batting" } },
    { ...structuredClone(t.statistics[0]), ...{ type: "pitching" }, labels: ["IP", "K"] },
  ];
  const box = (await reader(summary).sports.load(card)).card.boxScore!;
  assert.equal(box.title, "Batting"); assert.equal(box.groups?.[0].title, "Pitching");
  assert.deepEqual(box.groups?.[0].teams.map(t => t.players.length), [2, 2]);
});

test("football preserves ten populated statistic categories without losing special teams", async () => {
  const summary = data();
  const names = ["passing", "rushing", "receiving", "fumbles", "defensive", "interceptions", "kickReturns", "puntReturns", "kicking", "punting"];
  for (const t of summary.boxscore.players) t.statistics = names.map(name => ({ ...structuredClone(t.statistics[0]), ...{ name } }));
  const box = (await reader(summary).sports.load(card)).card.boxScore!;
  assert.equal(box.title, "Passing");assert.equal(box.groups?.length,9);
  assert.deepEqual(box.groups?.slice(-2).map(g=>g.title),["Kicking", "Punting"]);
});
