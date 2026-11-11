# Native result cards

Tot, personas and workers can include a fenced `tot-result` JSON block in a normal assistant reply. The normal message transport and history preserve it across devices and restarts. Assistant messages opt into rendering; user text and project documents remain ordinary Markdown. This is structured read-only content, with no arbitrary HTML, scripts, account actions or extra tool permissions.

Supported types:

- `score`: two-team scores or upcoming matchups, league, game state and a linked source. Unknown scores stay null, never zero. NBA team abbreviations select ESPN's public team artwork; other leagues can use source-supplied HTTPS logos. Failed images fall back to team initials while retaining the names and scores. Live scores are labelled as a snapshot rather than a continuously updating feed.
- `event`: calendar title, zoned date/time or all-day dates (exclusive end), location, cancellation state and source. Showing an event is not proof that an event was created or changed.
- `facts`: up to eight labelled values for standings, statistics, weather or other concise sourced results. Source logos are optional.

The shape and validation live in `backend/packages/shared/src/totResultCard.ts`. Native runtime instructions describe these shapes for all providers. Data comes from actual provider tools or observed sources; a card does not verify a model's claims by itself. Incomplete streaming data shows a preparation label, invalid data remains readable as JSON, and old prose replies are not reinterpreted or rewritten.

The presentation follows [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): quiet chrome, clear type roles and source artwork as the visual focus. Tot retains its own components and flow.
