# Copy packs

Copy packs add Zayt lines without an app release (engagement spec v4, D-38). Humor wears out with repetition faster than plain lines, and a daily user cycles through the bundled pools within a few months. The bundled pool stays the floor: without packs, or offline, every surface works as before.

## How a pack reaches a phone

1. A pack is a JSON file in `content/copy-packs/`. Drafts live in `content/copy-packs/drafts/`, which nothing publishes.
2. `npm run build:web` runs `scripts/prepare-web-data.sh`, which runs `scripts/publish-copy-packs.mjs`. It copies each pack byte for byte to `public/data/copy-packs/` and writes `manifest.json` with each pack's SHA-256. It stops the build when a pack lacks a recorded review in either language, or when there are more than 24 packs. The deploy job also runs `tests/unit/engagement-copy-pack.test.ts`, so a published pack with any line the device would drop stops the deploy.
3. The deployed site serves them at `https://hafizquran.app/data/copy-packs/`. Caddy sends `no-cache` for everything outside `/_expo/static/` and `/assets/`, so a new manifest is seen on the next check.
4. The apps check the manifest at most once a week (after a failure, once a day), on start, on return to the app and in the Android background work, while Settings > Zayt > New Zayt lines, Show Zayt and Zayt talks are on. Web fetches from its own origin. The requests carry nothing about the user.
5. On the device, `lib/engagement/copy-packs.ts` checks each pack against the manifest hash, its schema and its review, and checks every line against its own schema, the pack rules and the full 8.0 copy lint, counting the bundled bank and the packs listed before it. A failing pack or line is dropped and logged in the local engagement log (`copy_pack_drop`); the rest is used. Cached packs are checked again on each load, so a newer app with stricter rules never uses a line an older one accepted.

Removing a pack from `content/copy-packs/` removes it from the next manifest, and phones drop it at their next check.

The apps accept at most 24 packs in a manifest. A longer manifest would fail on every phone and no pack in it would be used, so the build refuses it. Retire packs oldest first: when a new pack would be the 25th, delete the oldest monthly pack in the same change. By then its lines have run their course, and the line memory and 10-day rule work the same on the remaining pool.

## Pack format

```json
{
  "schema": 1,
  "id": "2027-01",
  "title": "Month two variety",
  "review": {
    "en": { "reviewedBy": "Name", "reviewedAt": "2027-01-05" },
    "ar": { "reviewedBy": "Native Arabic reviewer", "reviewedAt": "2027-01-06" }
  },
  "lines": [
    { "id": "wird-1", "surface": "notification", "family": "wird", "en": "...", "ar": "...", "preds": ["am"] }
  ]
}
```

- `id` matches the file name. Line ids are lowercase letters, digits and hyphens, unique in the pack. A line's key on the device is `pack.<pack id>.<line id>`, so do not reuse a line id for different words in a later version of the same pack.
- `schema` is 1. A future format takes a higher number, and older apps skip it.
- `arF` is the Arabic form addressed to a woman, only where a line cannot avoid a gendered second-person verb (8.0). Prefer wording that needs none.
- Every line is a Zayt line. Plain lines carry information and may repeat, so they do not need packs.

## What a line may contain

| Surface | Families | Predicates |
| --- | --- | --- |
| notification | `wird` (morning), `gain` (evening without a stake) | `am`, `pm`, `streak`, `S`, `prayer`, `L3+`, `cond` |
| home | `open`, `done` | `am`, `pm`, `streak` |
| session | `done` | `am`, `pm`, `streak` |
| widget | `calm`, `steady`, `done` | `am` |

- Only variables the family's bundled lines already use, for example `{{step}}` in `notification/wird` or `widget/steady`. Home, session and widget `calm` and `done` lines take none. A line that prints the streak needs the `streak` predicate.
- No stake families (grace stake, streak evening, bedtime, make-up): loss wording comes with a release and its review.
- No religious text of any kind, no links, markup or code, and nothing from the D-46 list (Zayt never waited, kept, saved or guarded anything, and never misses the user).
- Widget lines fit 30 characters at worst-case values. Notification bodies fit 16 words, Home and session lines 12.
- Motif caps count the bundled bank. The hop is already at its cap of 12 in both languages, and warm-up and shine are at 12 in English, so packs avoid them.
- `npm run test:unit -- --runTestsByPath tests/unit/engagement-copy-pack.test.ts` runs the device checks over every pack in `content/copy-packs/` and its drafts. Run it before asking for review.

## Editorial calendar

The copy-pack editor is the owner or a writer the owner names. The editor owns this calendar.

- One pack a month, with at least 6 new lines per family above, per language.
- A seasonal pack before Ramadan, published at least a week before the 1st.
- Each Arabic line is written in Arabic from Zayt's premise list (spec 5.1), not translated, and reviewed by a native Arabic reader, who is named in `review.ar`. The English reviewer is named in `review.en`.
- To publish: run the test above, add both review entries, move the file from `drafts/` to `content/copy-packs/`, and deploy the web app. The build refuses a pack without both reviews. With 24 packs already published, retire the oldest in the same change.
- Freshness is measured on the device by M-21 (spec 9): at least 20 percent of Zayt impressions should be lines first seen in the last 30 days from month 3.

| Pack | For | State |
| --- | --- | --- |
| 2027-01 | month 2 variety, 48 lines | draft, awaiting English and native Arabic review |
| 2027-02 | month 3 variety, 48 lines | draft, awaiting English and native Arabic review |
