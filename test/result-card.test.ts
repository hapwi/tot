import test from "node:test";
import assert from "node:assert/strict";
import { parseTotResultCard, scoreTeamLogo } from "../backend/packages/shared/src/totResultCard.ts";
const score = {
  type: "score",
  league: "NBA",
  status: "final",
  teams: [
    { name: "Boston Celtics", abbreviation: "BOS", score: 123 },
    { name: "Philadelphia 76ers", abbreviation: "PHI", score: 101 },
  ],
  source: { label: "Box score", url: "https://www.espn.com/nba/scoreboard" },
};
const parse = (value: unknown) => parseTotResultCard(JSON.stringify(value));

test("score cards retain sourced results and distinguish unknown scores from zero", () => {
  assert.deepEqual(parse(score), score);
  const upcoming = {
    ...score,
    status: "scheduled",
    teams: score.teams.map((team) => ({ ...team, score: null })),
  };
  assert.deepEqual(parse(upcoming), upcoming);
  assert.equal(parse({ ...upcoming, status: "final" }), null);
  assert.equal(
    parse({ ...score, teams: [{ ...score.teams[0], score: -1 }, score.teams[1]] }),
    null,
  );
  assert.equal(
    parse({ ...score, teams: [{ ...score.teams[0], score: "1.5" }, score.teams[1]] }),
    null,
  );
  assert.equal(parse({ ...score, teams: [score.teams[0]] }), null);
  assert.equal(parse({ ...score, source: { label: "" } }), null);
  assert.equal(parse({ ...score, source: undefined }), null);
});

test("fantasy matchup cards preserve fractional points without rounding", () => {
  const fantasy = {
    ...score,
    league: "Fantasy NFL",
    teams: [
      { name: "My team", score: 116.6 },
      { name: "Opponent", score: 193.62 },
    ],
    source: { label: "Sleeper", url: "https://sleeper.com/" },
  };
  assert.deepEqual(parse(fantasy), fantasy);
  for (const invalid of [-0.1, 10001, "116.60", {}, []])
    assert.equal(
      parse({ ...fantasy, teams: [{ ...fantasy.teams[0], score: invalid }, fantasy.teams[1]] }),
      null,
    );
});

test("native result data rejects executable URLs, malformed data and unbounded rows", () => {
  for (const url of [
    "javascript:alert(1)",
    "data:image/svg+xml,evil",
    "file:///tmp/logo.png",
    "https://user:password@example.com/",
  ])
    assert.equal(parse({ ...score, source: { label: "Source", url } }), null);
  assert.equal(
    parse({
      ...score,
      teams: [{ ...score.teams[0], logoUrl: "javascript:alert(1)" }, score.teams[1]],
    }),
    null,
  );
  assert.equal(
    parse({ ...score, source: { ...score.source, logoUrl: "javascript:alert(1)" } }),
    null,
  );
  assert.equal(parseTotResultCard("{"), null);
  assert.equal(parseTotResultCard("x".repeat(12001)), null);
  assert.equal(parse({ type: "html", html: "<script>run()</script>", source: score.source }), null);
  const facts = {
    type: "facts",
    title: "Boston season",
    rows: [{ label: "Wins", value: "10" }],
    source: score.source,
  };
  assert.deepEqual(parse(facts), facts);
  assert.equal(parse({ ...facts, rows: [] }), null);
  assert.equal(parse({ ...facts, rows: Array(9).fill(facts.rows[0]) }), null);
});

test("calendar cards preserve all-day dates, timezone and cancellation without asserting a write", () => {
  const event = {
    type: "event",
    title: "Planning",
    start: "2026-11-12",
    end: "2026-11-13",
    allDay: true,
    timeZone: "America/Phoenix",
    source: { label: "Google Calendar" },
  };
  assert.deepEqual(parse(event), event);
  assert.deepEqual(parse({ ...event, cancelled: true }), { ...event, cancelled: true });
  assert.equal(parse({ ...event, start: "2026-11-31" }), null);
  assert.equal(parse({ ...event, end: "2026-11-11" }), null);
  assert.equal(parse({ ...event, timeZone: "invalid/zone" }), null);
  assert.equal(parse({ ...event, allDay: false })?.type, "event");
  assert.equal((parse({ ...event, allDay: false }) as { allDay: unknown }).allDay, null);
  assert.ok(
    parse({
      ...event,
      allDay: false,
      start: "2026-11-12T09:00:00-07:00",
      end: "2026-11-12T10:00:00-07:00",
    }),
  );
});

test("calendar metadata preserves observed colors and status while rejecting unsafe or invented forms", () => {
  const event = {
    ...resultCardFixtures.event,
    color: "#abc",
    calendar: { name: "Work", color: "#7986CB" },
    status: "confirmed",
  };
  assert.deepEqual(parse(event), event);
  assert.ok(parse({ ...event, status: "cancelled", cancelled: true }));
  for (const bad of [
    { ...event, color: "url(https://example.com/image)" },
    { ...event, color: "var(--primary)" },
    { ...event, color: "tomato" },
    { ...event, color: "#123456;display:none" },
    { ...event, calendar: { name: "Work", color: "7" } },
    { ...event, calendar: { color: "#abc" } },
    { ...event, status: "maybe confirmed" },
    { ...event, cancelled: "false" },
  ])
    assert.equal(parse(bad), null, JSON.stringify(bad));
  // Midnight is still a timed event; only explicit all-day date semantics select the all-day group.
  const midnight = {
    ...event,
    start: "2026-11-11T00:00:00-07:00",
    end: "2026-11-12T00:00:00-07:00",
    allDay: false,
  };
  assert.deepEqual(parse(midnight), midnight);
  assert.equal(parse({ ...midnight, allDay: true }), null);
});

test("agendas retain requested dates, mixed event types and old source-only payloads", () => {
  const agenda = resultCardFixtures.agenda;
  assert.deepEqual(parse(agenda), agenda);
  assert.ok(parse({ ...agenda, events: [], date: "2026-11-11" }));
  assert.equal(parse({ ...agenda, date: "2026-02-30" }), null);
  assert.equal(parse({ ...agenda, events: [{ ...agenda.events[0], color: "red" }] }), null);
  assert.equal(parse({ ...agenda, events: Array(9).fill(agenda.events[0]) }), null);
  const legacy = {
    type: "event",
    title: "Planning",
    start: "2026-11-12",
    allDay: true,
    timeZone: "America/Phoenix",
    source: { label: "Calendar" },
  };
  assert.deepEqual(parse(legacy), legacy);
  const generic = {
    type: "facts",
    title: "Today's calendar",
    rows: [{ label: "Veterans Day", value: "U.S. public holiday" }],
    source: legacy.source,
  };
  assert.deepEqual(parse(generic), generic);
});

test("incomplete calendar results still produce an agenda without inventing confirmed times", () => {
  const source = { label: "Google Calendar" };
  const missing = { title: "Test", allDay: null, calendar: { name: "Personal", color: "#cb30e0" } };
  const reported = {
    title: "Review",
    allDay: null,
    start: "2026-11-11T09:00:00",
    end: "2026-11-11T10:00:00",
    timeNote: "Timezone not returned.",
  };
  const agenda = {
    type: "agenda",
    title: "Today's calendar",
    date: "2026-11-11",
    timeZone: "America/Phoenix",
    events: [missing, reported, resultCardFixtures.agenda.events[0]],
    source,
  };
  assert.deepEqual(parse(agenda), agenda);
  const omitted = parse({ ...agenda, events: [{ title: "Time unavailable", start: "", end: "" }] });
  assert.ok(omitted?.type === "agenda");
  assert.deepEqual(omitted.events, [{ title: "Time unavailable", allDay: null }]);
  assert.ok(
    parse({ type: "event", date: "2026-11-11", timeZone: "America/Phoenix", source, ...missing }),
  );
  for (const start of [
    "2026-11-31T09:00:00",
    "2026-11-11T25:00:00",
    "maybe tomorrow",
    "javascript:alert(1)",
  ])
    assert.equal(parse({ ...agenda, events: [{ ...reported, start }] }), null);
  const unzoned = parse({ ...agenda, events: [{ ...reported, allDay: false }] });
  assert.ok(unzoned?.type === "agenda");
  assert.equal(
    unzoned.events[0]?.allDay,
    null,
    "valid unzoned values remain visible without entering the confirmed schedule",
  );
  assert.equal(parse({ ...agenda, events: [{ ...reported, allDay: "unknown" }] }), null);
  assert.ok(parse({ ...agenda, events: [{ ...missing, holiday: true }] }));
  assert.equal(parse({ ...agenda, events: [{ ...missing, holiday: "yes" }] }), null);
});

test("team artwork uses source metadata or known NBA team codes with a safe fallback", () => {
  const card = parse(score);
  assert.ok(card?.type === "score");
  assert.equal(
    scoreTeamLogo(card.teams[0], card.league),
    "https://a.espncdn.com/i/teamlogos/nba/500/bos.png",
  );
  assert.equal(
    scoreTeamLogo({ name: "Warriors", abbreviation: "GSW", score: 0 }, "NBA"),
    "https://a.espncdn.com/i/teamlogos/nba/500/gs.png",
  );
  assert.equal(
    scoreTeamLogo({ name: "Unknown", abbreviation: "../../bad", score: null }, "NBA"),
    undefined,
  );
  assert.equal(scoreTeamLogo(card.teams[0], "Other league"), undefined);
});

import { resultCardFixtures } from "./fixtures/result-card-data.ts";

test("every dedicated layout accepts its bounded source data without requiring external links", () => {
  for (const [type, fixture] of Object.entries(resultCardFixtures)) {
    const result = parse(fixture);
    assert.equal(result?.type, type, type);
    assert.ok(parse({ ...fixture, source: { label: "Native provider" } }), type);
  }
});

test("saved score cards discard retired box-score data and retain the score summary", () => {
  assert.deepEqual(
    parse({ ...score, boxScore: { expanded: true, columns: ["PTS"], teams: [] } }),
    score,
  );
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
    {
      ...f.email,
      messages: [{ from: "Sender", subject: "Message", avatarUrl: "javascript:alert(1)" }],
    },
    { ...f.quote, history: [1, 2], period: undefined },
    { ...f.quote, history: [1, Infinity] },
    { ...f.work, checks: [{ label: "Build", state: "verified-by-guess" }] },
    { ...f.event, details: { fields: [] } },
  ])
    assert.equal(parse(bad), null, JSON.stringify(bad));
  assert.ok(parse({ ...f.agenda, events: [] }));
  assert.ok(parse({ ...f.email, messages: [] }));
  assert.ok(parse({ ...f.quote, history: [0, 0], period: "1 day" }));
});

test("other supported leagues use source-confirmed team identities without path injection", () => {
  for (const [league, abbreviation, path] of [
    ["NFL", "NE", "nfl/500/ne"],
    ["MLB", "BOS", "mlb/500/bos"],
    ["NHL", "NJD", "nhl/500/nj"],
    ["WNBA", "NYL", "wnba/500/ny"],
  ])
    assert.equal(
      scoreTeamLogo({ name: "Team", abbreviation, score: null }, league!),
      `https://a.espncdn.com/i/teamlogos/${path}.png`,
    );
  assert.equal(
    scoreTeamLogo({ name: "Team", abbreviation: "../../bad", score: null }, "NFL"),
    undefined,
  );
});
