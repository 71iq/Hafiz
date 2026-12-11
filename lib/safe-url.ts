const ASCII_CONTROL = /[\u0000-\u001F\u007F]/;

function parseHttpLike(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096 || ASCII_CONTROL.test(trimmed)) return null;
  if (trimmed.startsWith("//") || trimmed.includes("\\")) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname || parsed.username !== "" || parsed.password !== "") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** True only for a well-formed HTTPS URL without embedded credentials or control characters. */
export function isSafeHttpsUrl(value: unknown): value is string {
  const parsed = parseHttpLike(value);
  return parsed !== null && parsed.protocol === "https:";
}

/**
 * True for an HTTPS OAuth authorization URL, or plain HTTP strictly on loopback during local
 * development. Rejects javascript:, data:, file:, intent:, protocol-relative strings, and userinfo.
 */
export function isSafeOAuthUrl(value: unknown): value is string {
  const parsed = parseHttpLike(value);
  if (!parsed) return false;
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
}

/**
 * True for an external link safe to hand to Linking.openURL or an anchor tag: https:, http:, or
 * (when opted in) mailto: without control characters. Rejects javascript:, data:, file:, etc.
 */
export function isSafeExternalUrl(
  value: unknown,
  options: Readonly<{ allowMailto?: boolean }> = {},
): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096 || ASCII_CONTROL.test(trimmed)) return false;
  if (options.allowMailto && /^mailto:/i.test(trimmed)) {
    const address = trimmed.slice("mailto:".length).split("?", 1)[0];
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address);
  }
  const parsed = parseHttpLike(trimmed);
  return parsed !== null && (parsed.protocol === "https:" || parsed.protocol === "http:");
}
