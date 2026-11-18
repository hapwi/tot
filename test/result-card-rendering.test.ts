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
