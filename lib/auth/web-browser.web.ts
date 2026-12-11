// Web uses direct window.location redirects for OAuth, never expo-web-browser's native auth session.
export async function openAuthSessionAsync(
  _url: string,
  _redirectUrl?: string,
): Promise<{ type: "cancel" | "dismiss" | "opened" | "locked" | "success"; url?: string }> {
  return { type: "cancel" };
}
