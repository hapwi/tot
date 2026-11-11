import test from "node:test";
import assert from "node:assert/strict";
import { parseTotResultCard, scoreTeamLogo } from "../backend/packages/shared/src/totResultCard.ts";
const score = { type: "score", league: "NBA", status: "final", teams: [
  { name: "Boston Celtics", abbreviation: "BOS", score: 123 },
  { name: "Philadelphia 76ers", abbreviation: "PHI", score: 101 },
], source: { label: "Box score", url: "https://www.espn.com/nba/scoreboard" } };
const parse = (value: unknown) => parseTotResultCard(JSON.stringify(value));

test("score cards retain sourced results and distinguish unknown scores from zero", () => {
  assert.deepEqual(parse(score), score);
  const upcoming = { ...score, status: "scheduled", teams: score.teams.map(team => ({ ...team, score: null })) };
  assert.deepEqual(parse(upcoming), upcoming);
  assert.equal(parse({ ...upcoming, status: "final" }), null);
  assert.equal(parse({ ...score, teams: [{ ...score.teams[0], score: -1 }, score.teams[1]] }), null);
  assert.equal(parse({ ...score, teams: [{ ...score.teams[0], score: 1.5 }, score.teams[1]] }), null);
  assert.equal(parse({ ...score, teams: [score.teams[0]] }), null);
  assert.equal(parse({ ...score, source: { label: "Unlinked" } }), null);
});

test("native result data rejects executable URLs, malformed data and unbounded rows", () => {
  for (const url of ["javascript:alert(1)", "data:image/svg+xml,evil", "file:///tmp/logo.png", "https://user:password@example.com/"])
    assert.equal(parse({ ...score, source: { label: "Source", url } }), null);
  assert.equal(parse({ ...score, teams: [{ ...score.teams[0], logoUrl: "javascript:alert(1)" }, score.teams[1]] }), null);
  assert.equal(parse({ ...score, source: { ...score.source, logoUrl: "javascript:alert(1)" } }), null);
  assert.equal(parseTotResultCard("{"), null);
  assert.equal(parseTotResultCard("x".repeat(12001)), null);
  assert.equal(parse({ type: "html", html: "<script>run()</script>", source: score.source }), null);
  const facts = { type: "facts", title: "Boston season", rows: [{ label: "Wins", value: "10" }], source: score.source };
  assert.deepEqual(parse(facts), facts);
  assert.equal(parse({ ...facts, rows: [] }), null);
  assert.equal(parse({ ...facts, rows: Array(9).fill(facts.rows[0]) }), null);
});

test("calendar cards preserve all-day dates, timezone and cancellation without asserting a write", () => {
  const event = { type: "event", title: "Planning", start: "2026-11-12", end: "2026-11-13", allDay: true,
    timeZone: "America/Phoenix", source: { label: "Google Calendar" } };
  assert.deepEqual(parse(event), event);
  assert.deepEqual(parse({ ...event, cancelled: true }), { ...event, cancelled: true });
  assert.equal(parse({ ...event, start: "2026-11-31" }), null);
  assert.equal(parse({ ...event, end: "2026-11-11" }), null);
  assert.equal(parse({ ...event, timeZone: "invalid/zone" }), null);
  assert.equal(parse({ ...event, allDay: false }), null);
  assert.ok(parse({ ...event, allDay: false, start: "2026-11-12T09:00:00-07:00", end: "2026-11-12T10:00:00-07:00" }));
});

test("team artwork uses source metadata or known NBA team codes with a safe fallback", () => {
  const card = parse(score);
  assert.ok(card?.type === "score");
  assert.equal(scoreTeamLogo(card.teams[0], card.league), "https://a.espncdn.com/i/teamlogos/nba/500/bos.png");
  assert.equal(scoreTeamLogo({ name: "Warriors", abbreviation: "GSW", score: 0 }, "NBA"), "https://a.espncdn.com/i/teamlogos/nba/500/gs.png");
  assert.equal(scoreTeamLogo({ name: "Unknown", abbreviation: "../../bad", score: null }, "NBA"), undefined);
  assert.equal(scoreTeamLogo(card.teams[0], "Other league"), undefined);
});

import { resultCardFixtures } from "./fixtures/result-card-data.ts";

test("every dedicated layout accepts its bounded source data without requiring external links", () => {
  for (const [type, fixture] of Object.entries(resultCardFixtures)) {
    const result = parse(fixture);
    assert.equal(result?.type, type, type);
    if (type !== "score") assert.ok(parse({ ...fixture, source: { label: "Native provider" } }), type);
  }
});

test("saved score cards discard retired box-score data and retain the score summary", () => {
  assert.deepEqual(parse({ ...score, boxScore: { expanded: true, columns: ["PTS"], teams: [] } }), score);
  assert.deepEqual(parse({ ...score, boxScore: "legacy incomplete result" }), score);
});

test("domain layouts reject malformed or unbounded data instead of inventing missing values", () => {
  const f = resultCardFixtures;
  for (const bad of [
    { ...f.table, rows: [{ label: "Team", values: [1] }] },
    { ...f.table, rows: Array(13).fill(f.table.rows[0]) },
    { ...f.weather, temperature: null },
    { ...f.weather, condition: "made-up" },
    { ...f.weather, forecast: Array(9).fill(f.weather.forecast[0]) },
    { ...f.agenda, events: [{ ...f.agenda.events[0], start: "not a date" }] },
    { ...f.agenda, timeZone: "invalid/zone" },
    { ...f.flight, arrival: { code: "PHX" } },
    { ...f.delivery, steps: [{ label: "Maybe", state: "guessed" }] },
    { ...f.email, messages: [{ from: "Sender", subject: "Message", avatarUrl: "javascript:alert(1)" }] },
    { ...f.quote, history: [1, 2], period: undefined },
    { ...f.quote, history: [1, Infinity] },
    { ...f.work, checks: [{ label: "Build", state: "verified-by-guess" }] },
    { ...f.event, details: { fields: [] } },
  ]) assert.equal(parse(bad), null, JSON.stringify(bad));
  assert.ok(parse({ ...f.agenda, events: [] }));
  assert.ok(parse({ ...f.email, messages: [] }));
  assert.ok(parse({ ...f.quote, history: [0, 0], period: "1 day" }));
});

test("other supported leagues use source-confirmed team identities without path injection", () => {
  for (const [league, abbreviation, path] of [["NFL", "NE", "nfl/500/ne"], ["MLB", "BOS", "mlb/500/bos"], ["NHL", "NJD", "nhl/500/nj"], ["WNBA", "NYL", "wnba/500/ny"]])
    assert.equal(scoreTeamLogo({ name: "Team", abbreviation, score: null }, league!), `https://a.espncdn.com/i/teamlogos/${path}.png`);
  assert.equal(scoreTeamLogo({ name: "Team", abbreviation: "../../bad", score: null }, "NFL"), undefined);
});
