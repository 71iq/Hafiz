import { formatCounted } from "./count";
import type { UIStringKey, UIStrings } from "./strings";

/**
 * Helper for string interpolation: interpolate("Page {{n}}", { n: 5 }) → "Page 5". A counted
 * placeholder, `{{n|minutes}}` or `{{n|minutes:gen}}`, words the count with its noun in the form the
 * number takes (lib/i18n/count.ts), in Arabic when the template or the value is Arabic: ٦ دقائق, not
 * ٦ دقيقة. A value that is not a count is written as it was passed.
 */
export function interpolate(
  template: string,
  vars: Record<string, string | number>,
): string {
  const arabic = /[\u0600-\u06ff]/.test(template);
  return Object.entries(vars).reduce((s, [k, v]) => {
    const counted = new RegExp(`\\{\\{${k}\\|([a-z]+)(?::(acc|gen))?\\}\\}`);
    const filled = s.replace(counted, (_match, noun: string, grammaticalCase: "acc" | "gen" | undefined) => {
      const language = arabic || /[\u0660-\u0669]/.test(String(v)) ? "ar" : "en";
      return formatCounted(v, noun, language, grammaticalCase ?? "nom") ?? String(v);
    });
    return filled.replace(`{{${k}}}`, String(v));
  }, template);
}

export function stringByKey(s: UIStrings, key: string, fallback = ""): string {
  return key in s ? s[key as UIStringKey] : fallback;
}
