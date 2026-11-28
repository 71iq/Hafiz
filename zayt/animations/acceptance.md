# Zayt render review

The [gallery](gallery.html) plays the full set at its intended slot size. Choose a first-week day for A20. The widget and Home section shows the selected pose, notification icon or prop on all four themes. [Contact strips](contacts) · [Widget art](widget-art.png) · [Rig pose table](rig-poses.json)

## What changed after viewing the renders

At 56 pt, A07's first sparkle burst was difficult to see on beige. The revised burst has larger four-point glints, deeper gold edges and staggered arrivals. Its front-facing cheer follows a counter-turn and one complete spin. The other leaf and the second wrist arrive later. [A07 pilot](pilot-slots.png)

The first-week light originally changed mostly in intensity. Each day now raises the visible edge of the light higher up the drop. Day six adds a single glint beside the face. The quarter-turn, two-hop, float and splash poses have more headroom, and the cartwheel tucks in enough to keep the twig inside the side edge. The second olive hangs clear of the leaves. [Day six](contacts/A20-S-6.png) · [Cartwheel](contacts/G05-S.png) · [Eight backgrounds](surfaces.png)

## Verification

All 4,994 nominal samples in the 61 tier and lighting exports matched their captured pixels at every nontransparent pixel and every alpha value. Each moving file starts and ends on the exact decoded A01 for its tier. The smallest transparent margin is two source pixels. The audit also checked the durations, play counts and parity of the light/beige and dark/AMOLED foregrounds. [Decoded measurements](review-metrics.json) · [Export inventory](size-report.md)

At a 390 px Chromium viewport, the gallery loaded all 184 slot, day and theme combinations offline. Replay, the reduced-motion poster and Arabic card direction worked. A06 and A07 painted identical held frames at 56 pt. Chromium's separate still-image scaling path differed from the animated hold by 1.11 RMS levels out of 255.

Android 10's image decoder played A07 at 45 × 56 and A15 at 90 × 112. With the decoder set to one play, both stopped on the same slot pixels as their starting pose and A01. The probe used the exported files directly. Physical-device playback, iOS animation, the installed Hafiz launcher experience and audience testing are unverified.
