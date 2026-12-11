// Platform-aware translation loader.
// On native: static require() map (Metro needs static string literals).
// On web: fetch() from /data/translations/ at runtime.

import { Platform } from "react-native";
import { readBundledJson } from "@/lib/database/bundled-json";

const nativeTranslationRequires: Record<string, () => any> = Platform.OS !== "web"
  ? {
      "en-bridges": () => readBundledJson(require("../../assets/native-data/translations/en-bridges.hafizdata")),
      id: () => readBundledJson(require("../../assets/native-data/translations/id.hafizdata")),
      bn: () => readBundledJson(require("../../assets/native-data/translations/bn.hafizdata")),
      ur: () => readBundledJson(require("../../assets/native-data/translations/ur.hafizdata")),
      fa: () => readBundledJson(require("../../assets/native-data/translations/fa.hafizdata")),
      hi: () => readBundledJson(require("../../assets/native-data/translations/hi.hafizdata")),
      tr: () => readBundledJson(require("../../assets/native-data/translations/tr.hafizdata")),
      ha: () => readBundledJson(require("../../assets/native-data/translations/ha.hafizdata")),
      fr: () => readBundledJson(require("../../assets/native-data/translations/fr.hafizdata")),
      ps: () => readBundledJson(require("../../assets/native-data/translations/ps.hafizdata")),
      sd: () => readBundledJson(require("../../assets/native-data/translations/sd.hafizdata")),
      ru: () => readBundledJson(require("../../assets/native-data/translations/ru.hafizdata")),
      ku: () => readBundledJson(require("../../assets/native-data/translations/ku.hafizdata")),
      uz: () => readBundledJson(require("../../assets/native-data/translations/uz.hafizdata")),
      sw: () => readBundledJson(require("../../assets/native-data/translations/sw.hafizdata")),
      om: () => readBundledJson(require("../../assets/native-data/translations/om.hafizdata")),
      am: () => readBundledJson(require("../../assets/native-data/translations/am.hafizdata")),
      so: () => readBundledJson(require("../../assets/native-data/translations/so.hafizdata")),
      az: () => readBundledJson(require("../../assets/native-data/translations/az.hafizdata")),
      kk: () => readBundledJson(require("../../assets/native-data/translations/kk.hafizdata")),
      ber: () => readBundledJson(require("../../assets/native-data/translations/ber.hafizdata")),
    }
  : {};

const TRANSLATION_FETCH_TIMEOUT_MS = 20_000;
const inFlightWebTranslations = new Map<string, Promise<any>>();

export async function loadTranslation(langCode: string): Promise<any> {
  if (Platform.OS === "web") {
    const existing = inFlightWebTranslations.get(langCode);
    if (existing) return existing;
    const request = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TRANSLATION_FETCH_TIMEOUT_MS);
      try {
        const resp = await fetch(`/data/translations/${langCode}.json`, { signal: controller.signal });
        if (!resp.ok) throw new Error(`No bundled translation for language: ${langCode}`);
        return await resp.json();
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      if (inFlightWebTranslations.get(langCode) === request) inFlightWebTranslations.delete(langCode);
    });
    inFlightWebTranslations.set(langCode, request);
    return request;
  }
  const loader = nativeTranslationRequires[langCode];
  if (!loader) throw new Error(`No bundled translation for language: ${langCode}`);
  return loader();
}

export { translationRequires } from "./translation-membership";
