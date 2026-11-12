# Tot interface direction and asset provenance

The conversation is a quiet working relationship, with compact evidence of actual T3 work. Avoid a corporate dashboard, org chart or workflow authoring canvas. Tot uses the T3 Soft theme. Light: a soft neutral canvas `oklch(0.973 0 0)` (`#f6f6f6`) for the conversation and work area, raised surfaces `oklch(0.988 0 0)` for cards, the composer and popovers, zinc ink, muted zinc text and fine zinc dividers, with a slightly darker sidebar shade `oklch(0.952 0 0)` (`#efefef`) framing the panes. Dark: a charcoal canvas `oklch(0.191 0 0)` (`#141414`), raised surfaces `oklch(0.222 0 0)`, hairline borders `oklch(0.260 0 0)` and a sidebar frame `oklch(0.226 0 0)` (`#1c1c1c`); depth comes from surface steps, not shadows. Phones paint the canvas edge to edge. The accent follows the companion color; the default Cobalt uses the theme's blue (`oklch(0.488 0.218 264)` in light, `oklch(0.571 0.210 264)` in dark). Errors, warnings and focus use the theme's colors, and other color is reserved for meaning such as waiting, settled and failed. The first-paint script (`src/theme-init.ts`), `web/index.html`, the theme hook in `web/src/components/preferences.tsx` and the desktop windows repeat the frame and canvas hex values, so change them together. Corners use a 0.625rem base radius; a status is one quiet signal: a small leading dot and a label in the tone's own color, with no tinted fill behind it (`tot-status-chip`, and the `success`, `warning` and `destructive` Badge variants). Where a card already leads with a state mark, the label drops its dot. Every card in a thread uses one surface (`tot-card`, with `tot-card-tile` for an icon square and `tot-card-interactive` for hover); cards keep a faint 1px shadow in light and sit one surface step above the conversation (`--tot-card-surface`) in dark, while menus, popovers and dialogs use the `--tot-shadow-popover` and `--tot-shadow-dialog` elevation tokens. Small labels use sentence case, never tracked uppercase. Type sizes come from the `text-ui-2xs`, `text-ui-xs`, `text-ui` and `text-body` tokens; `cn` in `web/src/lib/utils.ts` registers them as font sizes so merging keeps them beside a text color. Text uses the system UI font first (`-apple-system`, `BlinkMacSystemFont`), then locally bundled Inter. Align conversation text left, keep the conversation column near 800 pixels, and put secondary controls at the top right. Center only the initial welcome/onboarding moment.

```
Tot / head developer                                    project  settings
                          selected project / connection
                          continuing conversation
                          compact expandable T3 work
                          message composer
```

Settings are an accessible modal with grouped navigation (Tot, Work, System). Every page has a titled header with a one-line description, then titled sections of rows on a shared card (`web/src/components/settings-layout.tsx`); pages never draw their own headings or card styles. Reduced motion is respected. Appearance IDs stay stable for saved preferences: `pebble` → Pebble (the default), `bloom` → Loop, `drop` → Drop. A retired `orbit` value from earlier versions resolves to Pebble wherever preferences are read, so it never fails validation or drops other settings. No third-party AI logo is copied.

## Current companion

Pebble is Tot's default companion and its logo. The app favicon, apple-touch icon, PWA manifest icons, push notification icon and `desktop/icon.png` are always the Pebble face render (`public/assets/tot-pebble-face.png`), exported by `scripts/export-pwa-icons.sh` as `public/assets/pwa/tot-v3-*.png`. Bump `version` in that script when the logo changes so installed icons refresh. Choosing Loop or Drop changes only the in-app companion.

### Artwork

Built-in imagegen renders on transparent backgrounds; the exact prompts and provenance are in [tot-companion-prompts.json](tot-companion-prompts.json). The bodies carry no baked-in face so the face can animate:

- `public/assets/tot-pebble-body-v2.{png,webp}`: Pebble, the existing form with its eyes and mouth removed.
- `public/assets/tot-loop-body-v2.{png,webp}`: Loop, a wide, soft, rounded ring with a broad lower bridge.
- `public/assets/tot-drop-body-v2.{png,webp}`: Drop, a slender upright teardrop with a centred tip.

`web/src/lib/companion.ts` places a small code-drawn face on each body: two glossy navy capsule eyes with a tiny reflection and a short curved mouth. Placement is per appearance and expressed as percentages of the square artwork, so it stays adjustable.

### Colour

Twelve presets (Cobalt, Sky, Teal, Green, Violet, Plum, Rose, Coral, Orange, Amber, Silver, Graphite) recolour the same render with a CSS filter, so the gloss and shading are kept. Their IDs, labels, accents and filters live in `src/shared/companion.ts`; the server validates against it and the web app renders from it. The classic first-paint script and the accent rules in `web/src/index.css` repeat the IDs and accents, and `test/companion-contract.test.ts` keeps them in step. The original four IDs (`blue`, `violet`, `green`, `rose`) and their filters are unchanged.

### Motion

Motion uses CSS transforms only, with no render loop and no timers. Idle Tot breathes slowly, shifts its weight a little over a long cycle and glances aside now and then. Blinks run on an 11-second cycle: two single blinks and one double blink, each about 80ms closing and 120ms opening, with a random start per companion so several never blink together. Working Tot is the same companion, leaning in slightly and looking down, with a slower, smaller scan and a rhythmic settle; the change eases through one registered property (`--tot-attn`), so entering and leaving the state cause no jump or layout shift. Motion off or a reduced-motion system preference leaves a static face. Animation clocks pause while the page is hidden.
