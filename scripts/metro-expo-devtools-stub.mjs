// Bundled by Metro in place of expo/devtools for production expo-sqlite builds (metro.config.js).
// SQLiteDevToolsClient guards `require("expo/devtools")` behind `if (!__DEV__) return;`, but
// Metro still includes static requires unless redirected in production.
export async function getDevToolsPluginClientAsync() {
  return null;
}
