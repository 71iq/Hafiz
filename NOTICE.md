# Hafiz Notices

The Hafiz source code and project documentation are licensed under the MIT License unless a file says otherwise.

Bundled Quran text, fonts, translations, tafsir, tajweed, morphology, layout data, and other third-party datasets are not relicensed as MIT by this repository. Those materials remain subject to their original source terms, attribution requirements, and usage restrictions.

## Bundled Sources

- Quran text and metadata: bundled in `assets/data/quran-data.json` and related local SQLite imports.
- QCF2 / KFGQPC V2 fonts: bundled in `assets/fonts/QPC_V2/`. These fonts are free to use, copy, and distribute under their source terms, and may not be sold, modified, or reverse-engineered.
- Al-Muyassar tafsir: sourced from `spa5k/tafsir_api`, MIT License.
- Fi Zilal al-Quran tafsir: bundled as a Hafiz tafsir source.
- Sahih International English translation: bundled in `assets/data/translation-sahih.json`.
- Additional translations: bundled in `assets/data/translations/`.
- Page mapping data: sourced from `rn0x/Quran-Data`, MIT License.
- Word-by-word and Quranic resource data: bundled from Quranic resource datasets used by Hafiz.
- MASAQ morphology and i'rab data: CC BY 3.0.
- Tajweed data: sourced from `cpfair/quran-tajweed`, CC BY 4.0.
- Tajweed rule descriptions: adapted from educational tajweed references and bundled in `assets/data/tajweed-rules-en.json` and `assets/data/tajweed-rules-ar.json`.
- Reasons of revelation data: sourced from `mostafaahmed97/asbab-al-nuzul-dataset`, MIT License.

## Server configuration

`deploy/hetzner/envoy-lds.template.yaml` is Supabase's self-hosted Envoy listener template (github.com/supabase/supabase, `docker/volumes/api/envoy/`), Apache License 2.0, with one Hafiz change marked in the file. It is server configuration and is not part of the app.

## Android compression

The Android reader uses Zstandard and zstd-jni. Their original BSD license texts are included under `assets/licenses/` in the APK.

## Attribution Principle

When redistributing Hafiz, keep this notice, the MIT license, and any source-specific notices required by the bundled datasets and fonts. Do not remove attribution for Quranic text, fonts, translations, tafsir, tajweed, morphology, or other third-party materials.

If a source-specific license or attribution term needs to be clarified, update this file before broad redistribution.
