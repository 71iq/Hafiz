import { formatCounted } from "./count";
import type { UIStringKey, UIStrings } from "./strings";

type InterpolatePart =
  | Readonly<{ kind: "literal"; text: string }>
  | Readonly<{ kind: "plain"; raw: string; key: string }>
  | Readonly<{ kind: "counted"; raw: string; key: string; noun: string; grammaticalCase: "nom" | "acc" | "gen" }>;

type CompiledTemplate = Readonly<{
  arabic: boolean;
  parts: readonly InterpolatePart[];
}>;

const ARABIC_CHAR_RE = /[\u0600-\u06ff]/;
const ARABIC_DIGIT_RE = /[\u0660-\u0669]/;
const TOKEN_RE = /\{\{([^{}|]+?)(?:\|([a-z]+)(?::(acc|gen))?)?\}\}/g;
const MAX_INTERPOLATE_CACHE = 512;
const templateCache = new Map<string, CompiledTemplate>();

function compileTemplate(template: string): CompiledTemplate {
  const cached = templateCache.get(template);
  if (cached) return cached;

  const arabic = ARABIC_CHAR_RE.test(template);
  const parts: InterpolatePart[] = [];
  if (template.includes("{{")) {
    let last = 0;
    TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_RE.exec(template)) !== null) {
      if (match.index > last) {
        parts.push({ kind: "literal", text: template.slice(last, match.index) });
      }
      const key = match[1];
      const noun = match[2];
      if (noun) {
        const grammaticalCase = match[3] === "acc" || match[3] === "gen" ? match[3] : "nom";
        parts.push({ kind: "counted", raw: match[0], key, noun, grammaticalCase });
      } else {
        parts.push({ kind: "plain", raw: match[0], key });
      }
      last = match.index + match[0].length;
    }
    if (last < template.length) {
      parts.push({ kind: "literal", text: template.slice(last) });
    }
  } else {
    parts.push({ kind: "literal", text: template });
  }

  const compiled: CompiledTemplate = { arabic, parts };
  if (templateCache.size >= MAX_INTERPOLATE_CACHE) {
    const oldest = templateCache.keys().next().value;
    if (oldest !== undefined) templateCache.delete(oldest);
  }
  templateCache.set(template, compiled);
  return compiled;
}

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
  const compiled = compileTemplate(template);
  const { parts, arabic } = compiled;
  if (parts.length === 1 && parts[0].kind === "literal") return parts[0].text;
  let out = "";
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.kind === "literal") {
      out += part.text;
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(vars, part.key)) {
      out += part.raw;
      continue;
    }
    const v = vars[part.key];
    if (part.kind === "plain") {
      out += String(v);
    } else {
      const language = arabic || (typeof v === "string" && ARABIC_DIGIT_RE.test(v)) ? "ar" : "en";
      out += formatCounted(v, part.noun, language, part.grammaticalCase) ?? String(v);
    }
  }
  return out;
}

export function stringByKey(s: UIStrings, key: string, fallback = ""): string {
  return key in s ? s[key as UIStringKey] : fallback;
}
