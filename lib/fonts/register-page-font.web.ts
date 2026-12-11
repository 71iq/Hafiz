import { QPC_V4_TAJWEED_FONTS } from "./qpc-v4-tajweed-fonts";
import { registerFont } from "./register-font";
import type { QuranPageFontStyle } from "./page-style";

let qpcV2FontsPromise: Promise<Record<number, string | number>> | null = null;

function loadQpcV2Fonts() {
  qpcV2FontsPromise ??= import("./qpc-v2-fonts").then((mod) => mod.QPC_V2_FONTS);
  return qpcV2FontsPromise;
}

/**
 * Web loads the 604-page QPC_V2 font map lazily on first Mushaf/Hifz font request so the 11.4 KB
 * URL table stays out of __common.js on non-reading routes.
 */
export async function registerPageFont(name: string, style: QuranPageFontStyle, page: number) {
  const source = style === "qcf2" ? (await loadQpcV2Fonts())[page] : QPC_V4_TAJWEED_FONTS[page];
  return registerFont(name, source);
}
