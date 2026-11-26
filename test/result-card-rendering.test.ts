import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("chat renders fractional scores and keeps malformed result payloads out of the reply", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-result-render-"));
  const server = await createServer({
    cacheDir,
    optimizeDeps: { noDiscovery: true, entries: [] },
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { Markdown } = await server.ssrLoadModule("/src/components/markdown.tsx");
    const card = {
      type: "score",
      league: "Fantasy NFL",
      status: "final",
      teams: [
        { name: "My team", score: 116.6 },
        { name: "Opponent", score: 193.62 },
      ],
      source: { label: "Sleeper", url: "https://sleeper.com/" },
      checkedAt: "2026-11-23T20:36:00Z",
      date: "2026-11-23",
    };
    const fenced = (value: string) => `Before\n\n\`\`\`tot-result\n${value}\n\`\`\`\n\nAfter`;
    const render = (value: string, streaming = false) =>
      renderToStaticMarkup(
        createElement(Markdown, {
          text: fenced(value),
          resultCards: true,
          streaming,
        }),
      );
    const html = render(JSON.stringify(card));
    assert.match(html, /My team/);
    assert.match(html, />116\.60</);
    assert.match(html, /193\.62/);
    assert.match(html, />Final</);
    assert.match(html, /dateTime="2026-11-23"/i);
    assert.doesNotMatch(html, /Checked/);
    const live = render(JSON.stringify({ ...card, status: "live", date: undefined }));
    assert.match(live, />116\.60</);
    assert.doesNotMatch(live, /data-slot="badge"|Checked|<time\b/);
    const facts = render(JSON.stringify({
      type: "facts",
      title: "League summary",
      rows: [{ label: "Matchups", value: "2" }],
      source: card.source,
      checkedAt: card.checkedAt,
    }));
    assert.match(facts, /League summary/);
    assert.doesNotMatch(facts, /Checked|<time\b/);
    const picks = render(JSON.stringify({
      type: "table", title: "ATS picks", columns: ["Spread"], league: "NFL",
      rows: [
        { label: "Eagles", abbreviation: "PHI", values: ["+8.5"] },
        { label: "Chiefs", abbreviation: "KC", values: ["+3"] },
      ],
      source: card.source,
    }));
    assert.match(picks, /data-size="sm"/);
    assert.match(picks, /divide-y/);
    assert.match(picks, /<dl\b/);
    assert.match(picks, /phi\.png/);
    assert.match(picks, /Eagles<\/span><\/dt><dd[^>]+>.*?\+8\.5<\/dd>/);
    assert.equal(picks.match(/Eagles/g)?.length, 1);
    assert.doesNotMatch(picks, /<table\b|overflow-x-auto/);
    const matchups = [
      card,
      {
        ...card,
        teams: [
          { name: "Home", score: 0 },
          { name: "Away", score: 3 },
        ],
      },
    ];
    const scoreboard = renderToStaticMarkup(
      createElement(Markdown, {
        text: matchups
          .map((game) => fenced(JSON.stringify({ ...game, source: { label: "League feed" } })))
          .join("\n\n"),
        resultCards: true,
      }),
    );
    assert.equal(scoreboard.match(/data-slot="tot-result-card"/g)?.length, 2);
    assert.match(scoreboard, /My team/);
    assert.match(scoreboard, /Home/);
    for (const raw of ['{"privatePayload":"raw data"}', '{"type":"score"', "not JSON"]) {
      for (const streaming of [false, true]) {
        const result = render(raw, streaming);
        assert.match(result, /Before/);
        assert.match(result, /After/);
        assert.doesNotMatch(
          result,
          /could not be formatted|Preparing result|privatePayload|raw data|not JSON|<details/,
        );
      }
    }
    const ordinary = renderToStaticMarkup(
      createElement(Markdown, {
        text: '```json\n{"value":"ordinary code"}\n```',
        resultCards: true,
      }),
    );
    assert.match(ordinary, /ordinary code/);
  } finally {
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("calendar cards render a compact day agenda that keeps all-day, timed and unconfirmed rows apart", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "tot-calendar-render-"));
  const server = await createServer({
    cacheDir,
    optimizeDeps: { noDiscovery: true, entries: [] },
    configFile: false,
    root: fileURLToPath(new URL("../web", import.meta.url)),
    resolve: { alias: { "@": fileURLToPath(new URL("../web/src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    oxc: { jsx: { runtime: "automatic" } },
  });
  try {
    const { CalendarResultCard } = await server.ssrLoadModule(
      "/src/components/chat/result-card-calendar.tsx",
    );
    const { resultCardFixtures } = await import("./fixtures/result-card-data.ts");
    const agenda = {
      ...resultCardFixtures.agenda,
      events: [
        ...resultCardFixtures.agenda.events,
        { title: "Dentist", allDay: null, start: "2026-11-11T15:00:00", timeNote: "No zone" },
      ],
    };
    const html = renderToStaticMarkup(createElement(CalendarResultCard, { card: agenda }));
    assert.doesNotMatch(html, /calendar-date-plate/);
    // The date tile names the requested day without shifting it to the host zone.
    assert.match(html, /aria-label="Wednesday, November 11, 2026"/);
    assert.match(html, /Wednesday · 5 events · MST/);
    assert.equal(html.match(/America\/Phoenix/g)?.length, 1, "the IANA zone appears once");
    const section = (label: string) =>
      html.match(new RegExp(`<section aria-label="${label}"[^>]*>[\\s\\S]*?</section>`))?.[0] ?? "";
    assert.match(section("All day"), /Veterans Day/);
    assert.doesNotMatch(section("All day"), /Dentist|Planning session/);
    const schedule = section("Schedule");
    assert.ok(
      schedule.indexOf("Midnight check-in") < schedule.indexOf("Planning session") &&
        schedule.indexOf("Planning session") < schedule.indexOf("Project review"),
      "timed events are chronological",
    );
    assert.match(schedule, /Until 10:00 AM · Studio/);
    assert.match(
      section("Time unconfirmed"),
      /Dentist[\s\S]*Reported Nov 11, 3:00 PM[\s\S]*No zone/,
    );
    assert.doesNotMatch(schedule, /Dentist/);
    const allDay = renderToStaticMarkup(
      createElement(CalendarResultCard, {
        card: {
          type: "event",
          title: "Offsite",
          start: "2026-11-11",
          end: "2026-11-13",
          allDay: true,
          timeZone: "Pacific/Kiritimati",
          source: { label: "Calendar" },
        },
      }),
    );
    assert.match(allDay, /aria-label="Wednesday, November 11, 2026"/);
    assert.match(allDay, /Wednesday · All day, through Thu, Nov 12/);
  } finally {
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
});
