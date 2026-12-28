# Zayt render studio

## App performances

The app plays the 3D model as local Rive files. After studio setup, use a separate tool directory for the writer and an empty scratch directory for its frames.

```sh
npm install --prefix "$HOME/.cache/hafiz-rive-author" --ignore-scripts --no-save rive-mcp-server@0.12.0
node zayt/rig/build.mjs "$HOME/.cache/hafiz-rive-author" "$HOME/.cache/hafiz-zayt-studio/rig-frames"
node zayt/studio/catalog.mjs --registry-only
node scripts/widget-zayt/render.mjs
node scripts/widget-zayt/skies.mjs
```

The rig builder samples the model directly at 24 fps for actions and 12 fps for resting poses. Home greetings show a wink, a wave or a bead catch, and a hand over the heart. At the first lifetime tier the earned trick replaces the second greeting. The first week uses the A20 levels, the day-three A07 and a day-seven A07week finale. It writes the stills, loading image, reminder icons and playback table. Each performance contains only its own trimmed textures. Keep the gallery movies out of the app import graph. The Android launcher uses WebP frames from the same camera and model. The widget renderer writes its own `hafiz_zayt_*` stills and animation lists. Two performances share each of the three deadline windows. Small frames are shared where a gesture returns to the same pose. Keep the decoded frame limit in the widget tests.

## Reference gallery

The checked-in WebP movies and contact sheets document the earlier v5 model. Open the [offline gallery](../animations/gallery.html) to try a performance at its app size, compare the widget art across themes, or hear the two practice cues. The S, M and L slots are 56, 112 and 160 pt. A clip starts and ends on A01. The event poster can show a wave, a seated pose or another recognizable moment when animation is disabled.

## Rebuild

On x86-64 Linux with Node 24.18.0, run these commands from the repository root. Setup installs the pinned Three.js, Chromium, sharp and libwebp tools in `~/.cache/hafiz-zayt-studio`. Capture and playback then work offline. `ZAYT_CACHE` selects a different tool cache and `ZAYT_WORK` selects a different frame directory. `ZAYT_LD_LIBRARY_PATH` can supply Chromium's shared libraries.

```sh
node zayt/studio/setup.mjs
node zayt/studio/render.mjs --encode pilot
node zayt/studio/sheets.mjs pilot
```

Inspect A07 at 56 pt on beige and AMOLED. The contact strip contains decoded WebP frames. To build the rest of the catalog and the gallery, run the following commands in order.

```sh
node zayt/studio/render.mjs --encode remaining
node zayt/studio/art.mjs
node zayt/studio/sound.mjs
node zayt/studio/catalog.mjs
node zayt/studio/rig-export.mjs
node zayt/studio/sheets.mjs all
node zayt/studio/overview.mjs
node zayt/studio/art-sheet.mjs
node zayt/studio/reference.mjs
node zayt/studio/gallery.mjs
node zayt/studio/audit.mjs
node zayt/studio/review-metrics.mjs
node zayt/studio/gallery-check.mjs
```

Select an ID to rebuild all of its exports, for example `node zayt/studio/render.mjs --encode A20`. An export key selects one file, such as `A07-S-amoled`. `node zayt/studio/repro.mjs A06-S` repeats a capture and compares the raw frame hashes. Set `ZAYT_EVIDENCE` to write grouped review strips and Chromium evidence to an external directory.

## Model and motion

[The model](model.mjs) attaches the arms, feet and olive sprig to [the drop](drop.mjs). Each horizontal slice widens as it compresses, so a landing moves oil toward the base. The tip bends behind a turn and carries the sprig with it. [The poses](poses.mjs) sample the preceding 0.4 seconds of movement to reproduce the same response when the player skips or revisits a frame.

[The material](oil.mjs) traces light through the deformed cross sections. The refractive index of 1.469 falls within the [Codex olive oil range, Appendix 2.2](https://www.fao.org/fao-who-codexalimentarius/sh-proxy/pl/?lnk=1&url=https%253A%252F%252Fworkspace.fao.org%252Fsites%252Fcodex%252FStandards%252FCXS%2B33-1981%252FCXS_033e.pdf#page=10). The studio lights, absorption and golden arcs are art directed. The curved leaves have [paler undersides](https://plants.ces.ncsu.edu/plants/olea-europaea/common-name/european-olive/). Pass `bare: true` in the capture style to check the silhouette without the sprig.

The olive hangs from a short stem on the sprig and follows the delayed leaf motion. Its pivot keeps it attached through tilts and turns. The fixed camera samples each axis at twice the target resolution. The studio bakes the highlights into each frame and keeps the rim translucent. Playback blends those pixels with the card or widget background. It never samples the learner's screen. Run `node --test zayt/studio/poses.test.mjs` to check landings, seeking and the return to a still.

[The manifest](animations.json) lists the tiers, durations, first-week levels and eight growth props. The encoder stores lossless WebP at 48 nominal samples per second, merges identical holds, and writes the full A01 canvas at both ends. White and beige share the same gold edge. Dark and AMOLED share the amber spill. Foregrounds without an exterior light or sparkle use one transparent asset across all four themes. Props use four light rigs.

The [rig pose table](../animations/rig-poses.json) contains joint anchors, channel units, named poses, and frame-indexed tracks for every performance. Missing tracks take their rest value. Use shortest-arc interpolation for rotation. The twelve transition tracks identify the exact source and destination frame inside their rest endpoints so a rig already in either state can use the middle of the transition.

## Gallery and Android exports

For a full gallery rebuild, `catalog.mjs` copies the motion into `assets/zayt`, preserves the earlier require paths and generates the literal Metro catalog in `lib/zayt/assets.ts` and the app registry in `lib/zayt/stills.ts`. `zaytClip` in `lib/zayt/gallery.ts` accepts the effective theme or the existing dark-mode boolean. A20 takes an optional day from 1 through 6. `zaytGrowth` returns a tier's trick ID and Home prop. Session selection and replay are owned by the app.

`art.mjs` writes the 600 × 720 widget stills, launcher fallback frames, month mark, tier props and five 192 × 192 notification icons into `android/app/src/main/res/drawable-nodpi`. Historic widget identifiers resolve to cheerful poses for saved timelines. Android's two mono SoundPool sources live in `res/raw`. The [art index](../animations/art.json) maps each still and prop to its files.
