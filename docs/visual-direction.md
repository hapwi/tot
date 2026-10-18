# Tot interface direction and asset provenance

The conversation is a quiet working relationship, with compact evidence of actual T3 work. Avoid a corporate dashboard, org chart or workflow authoring canvas. Use cool paper `#f7f9fc`, white `#ffffff`, slate ink `#24324b`, muted slate `#748198`, cobalt `#315fdc`, and fine dividers `#e2e7f0`. The rebuilt chat uses locally bundled Geist, replacing the early Aptos/Segoe UI/system font stack. Align conversation text left, keep the conversation column near 800 pixels, and put secondary controls at the top right. Center only the initial welcome/onboarding moment.

```
Tot / head developer                          overview  project  settings
                          selected project / connection
                          continuing conversation
                          compact expandable T3 work
                          message composer
```

The manual or idle overview replaces the conversation temporarily; it does not become the default landing surface after setup. Settings are an accessible modal with model/project, Hapstack and companion customization. Reduced motion is respected. The first vector cartoon planet was rejected by the user and replaced with generated high-resolution transparent artwork. The generated source PNG is the still used for the icon/favicon; CSS adds gentle motion to the same image in-app. Appearance IDs remain stable internally for saved preferences: orbit → Knot, pebble → Pebble, bloom → Loop. No third-party AI logo is copied.

## Generated assets

Built-in imagegen tool, transparent-background generation; all originals are copied into the repository. PNGs use RGBA with genuine alpha. No provider credentials or image-generation API key were needed.

- `public/assets/tot-knot.png`: 1254 × 1254, default mark.
- `public/assets/tot-pebble.png`: alternate organic companion.
- `public/assets/tot-loop.png`: alternate open loop companion.

Default mark prompt (verbatim):

> Use case: logo-brand. Create a production-quality high-resolution app identity mark for Tot, a persistent personal developer companion. One single centered abstract sculptural mark, not a character illustration. A beautiful compact continuous folded liquid form, like a softly knotted pebble or fluid three-lobed torus, with an elegant recognizable silhouette. Smooth deep cobalt blue with subtle periwinkle highlights, tactile satin material, extraordinary smooth antialiased edges and restrained studio lighting. Strong shape readable at 24 pixels yet beautiful at 256 pixels. Transparent background with true alpha, square canvas, mark occupies 80 percent of canvas, front three-quarter perspective, no floor or cast shadow outside the object. It will be animated gently in the app and a still will be used as the app icon. Feel quietly intelligent, approachable, premium and personal. No eyes, face, mouth, planet, orbit ring, star, sparkle, text, letter T, border, square app tile, watermark or extra objects. Original identity, do not replicate existing AI company logos. Render at highest available resolution.

Common prefix for each alternative (verbatim):

> Use case: logo-brand. Asset type: high-resolution identity mark for Tot, an intelligent developer companion. One single centered premium abstract sculptural mark on true transparent alpha background. Cobalt blue satin material with soft periwinkle highlights, smooth studio rendering, sharp antialiased edges, strong silhouette readable at 24px. Square canvas, object fits with 10 percent margin on every side. No text, letters, eyes, mouth, face, planet, rings, stars, sparkles, watermark, floor, cast shadow, app tile, or extra objects. Original identity, do not copy any existing AI company logo.

Pebble suffix:

> Subject: a softly folded asymmetrical rounded pebble, with one beautifully sculpted inward crease giving it a sense of quiet life. Not a knot, no holes. Polished, simple, organic, gently intelligent.

Loop suffix:

> Subject: a single thick softly inflated continuous Mobius loop, gently twisted once, with a compact rounded triangular silhouette and a central opening. Elegant original sculptural form, effortless and balanced.

## Current companion revision

The user requested integrated eyes while keeping the high-resolution sculptural finish. Current UI assets are `public/assets/tot-knot-eyes.png`, `public/assets/tot-pebble-eyes.png` and `public/assets/tot-loop-eyes.png`. These retain restrained obsidian capsule eyes, no mouth or googly eyeballs. Exact prompts and built-in imagegen provenance are in [tot-companion-prompts.json](tot-companion-prompts.json). Claude implemented their shared animation, color/style live preview, saved settings, static tinted favicon and shadcn chat integration. Browser checks confirmed that preview changes are immediate and actual animation transforms change; Save was checked in an isolated instance.


## Face and motion update

The current assets are tot-knot-face.png, tot-pebble-face.png and tot-loop-face.png: premium transparent sculptural renders with small integrated eyes and a restrained curved line mouth. They replace the eyes-only revision in the app and favicon. Only the central chat-header companion animates; assistant messages have no duplicate avatar. Idle poses make occasional gentle hops; the working pose becomes matching glossy moving dots. Live appearance/color previews and reduced-motion/off choices are retained. Built-in imagegen output provenance is recorded in the manifest; no new images were generated during this cleanup.

Working motion now uses a coordinated 5.4-second liquid phrase: three larger glossy droplets gather, reach, exchange positions and settle, with a gentle shared sway. Entry and return use soft scale/opacity transitions. The motion override always respects the OS reduced-motion preference. Browser inspection checked changing transforms at the actual 64px header size and the motion-off/idle return; no provider work was launched for the animation preview.
