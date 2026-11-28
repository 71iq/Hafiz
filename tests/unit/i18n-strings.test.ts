import { strings } from "@/lib/i18n/strings";

describe("bilingual UI strings", () => {
  it("keeps English and Arabic string keys in parity", () => {
    const englishKeys = Object.keys(strings.en).sort();
    // A key ending in __f is the Arabic form addressed to a woman (engagement 8.0), with no English twin.
    const arabicKeys = Object.keys(strings.ar)
      .filter((key) => !key.endsWith("__f"))
      .sort();

    expect(arabicKeys).toEqual(englishKeys);
  });

  it("gives every Arabic __f variant a base key", () => {
    const variants = Object.keys(strings.ar).filter((key) => key.endsWith("__f"));
    expect(variants.filter((key) => !(key.slice(0, -3) in strings.en))).toEqual([]);
  });

  it("does not leave empty string values in either locale", () => {
    for (const [locale, localeStrings] of Object.entries(strings)) {
      for (const [key, value] of Object.entries(localeStrings)) {
        expect(`${locale}.${key}`).toBeTruthy();
        expect(value.trim().length).toBeGreaterThan(0);
      }
    }
  });
});
