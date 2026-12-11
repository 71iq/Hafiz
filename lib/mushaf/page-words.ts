import { Platform } from "react-native";

export type PageWordsByLine = Record<string, string>;
export type PageWordsData = PageWordsByLine[];

// Authoritative per-page, per-line word mapping from quran.com
// pageWordsData[pageIndex] = { "lineNumber": "word1 word2 ..." }
// On native: require() (small enough at 400KB). On web: lazy-fetched.
let pageWordsData: PageWordsData | null =
  Platform.OS !== "web"
    ? require("../../assets/data/layout/page-words.json")
    : null;

let pageWordsPromise: Promise<PageWordsData> | null = null;

export function getLoadedPageWordsData(): PageWordsData | null {
  return pageWordsData;
}

export function loadPageWordsData(): Promise<PageWordsData> {
  if (pageWordsData) return Promise.resolve(pageWordsData);
  if (!pageWordsPromise) {
    pageWordsPromise = fetch("/data/layout/page-words.json")
      .then((r) => {
        if (!r.ok) throw new Error(`page-words HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        pageWordsData = data;
        return data;
      })
      .finally(() => {
        pageWordsPromise = null;
      });
  }
  return pageWordsPromise;
}
