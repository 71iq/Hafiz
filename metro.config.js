const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const { MIRROR_EXTENSION, mirrorNativeData } = require("./scripts/native-data-mirror.cjs");

// Native loaders require dataset mirrors so Metro ships them as assets, not JavaScript (RF188).
mirrorNativeData(__dirname);

const config = getDefaultConfig(__dirname);

// Include EXPO_PUBLIC_* values and custom Metro/Babel transform scripts in cacheVersion so builds
// can reuse the Metro transform cache safely across QA, release, and web environments.
const publicEnv = Object.keys(process.env)
  .filter((key) => key.startsWith("EXPO_PUBLIC_"))
  .sort()
  .map((key) => [key, process.env[key]]);
const cacheSalt = crypto
  .createHash("sha256")
  .update(
    JSON.stringify({
      base: config.cacheVersion ?? "",
      nodeEnv: process.env.NODE_ENV ?? "",
      publicEnv,
      babelConfig: fs.readFileSync(path.join(__dirname, "babel.config.js"), "utf8"),
      iconPlugin: fs.readFileSync(path.join(__dirname, "scripts/babel-plugin-direct-icon-imports.cjs"), "utf8"),
      zodShim: fs.readFileSync(path.join(__dirname, "scripts/metro-zod-locales.mjs"), "utf8"),
    }),
  )
  .digest("hex")
  .slice(0, 16);
config.cacheVersion = `${config.cacheVersion ?? "1"}-${cacheSalt}`;

// Exclude non-bundle directories from Metro's FileMap crawl (build outputs, native Gradle trees,
// test artifacts, docs, and generated public/data mirrors).
const escapedRoot = __dirname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ignoredDirs = [
  "\\.refactor-baseline",
  "\\.ralph",
  "android",
  "dist",
  "web-build",
  "public[\\\\/]data",
  "test-results",
  "playwright-report",
  "coverage",
  "zayt",
  "docs",
  "supabase[\\\\/]migrations",
  "quran\\.com-frontend-next",
];
const extraBlockList = new RegExp(`^${escapedRoot}[\\\\/](?:${ignoredDirs.join("|")})(?:[\\\\/]|$)`);
const existingBlockList = config.resolver.blockList;
config.resolver.blockList = Array.isArray(existingBlockList)
  ? [...existingBlockList, extraBlockList]
  : existingBlockList
    ? [existingBlockList, extraBlockList]
    : extraBlockList;

// Add app data, animation, and web font extensions for bundled assets.
config.resolver.assetExts.push("db", "wasm", "riv", "woff", "woff2", MIRROR_EXTENSION);

// Preserve Unicode literals so bundled Arabic data stays below the JS string limit.
config.transformer.minifierConfig.output.ascii_only = false;

// zod's entry re-exports its error messages in 64 languages (208 KB) as `z.locales`. Hafiz shows its
// own Arabic and English messages and never reads that namespace, and Metro cannot drop an unused
// re-export, so the two places zod re-exports it get the English-only module instead.
const ZOD_LOCALE_INDEX = "../locales/index.js";
const ZOD_REEXPORTERS = /[\\/]node_modules[\\/]zod[\\/]v4[\\/](?:classic[\\/]external|core[\\/]index)\.js$/;
const zodEnglishLocale = path.join(__dirname, "scripts/metro-zod-locales.mjs");
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === ZOD_LOCALE_INDEX && ZOD_REEXPORTERS.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: zodEnglishLocale };
  }
  return context.resolveRequest(context, moduleName, platform);
};

// In production exports, react-native-css-interop otherwise runs Tailwind twice per entry (virtual
// module + filesystem write) and once more for the SSR server bundle (3x total). Using
// forceWriteFileSystem in production and coalescing concurrent non-dev getTransformOptions calls per
// platform compiles Tailwind exactly once with identical output.
const isProduction = process.env.NODE_ENV === "production";
const nativeWindConfig = withNativeWind(config, {
  input: "./global.css",
  inlineRem: 16,
  forceWriteFileSystem: isProduction,
});

if (typeof nativeWindConfig.transformer?.getTransformOptions === "function") {
  const originalGetTransformOptions = nativeWindConfig.transformer.getTransformOptions;
  const prodTransformByPlatform = new Map();
  const withNativeInlineRequires = (options, platform) => {
    if (!platform || platform === "web") return options;
    return {
      ...options,
      transform: {
        ...options?.transform,
        inlineRequires: true,
      },
    };
  };
  nativeWindConfig.transformer.getTransformOptions = (entryPoints, transformOptions, getDependenciesOf) => {
    const platform = transformOptions?.platform || "native";
    if (transformOptions && transformOptions.dev === false) {
      let pending = prodTransformByPlatform.get(platform);
      if (!pending) {
        pending = Promise.resolve(originalGetTransformOptions(entryPoints, transformOptions, getDependenciesOf))
          .then((options) => withNativeInlineRequires(options, platform))
          .catch((err) => {
            prodTransformByPlatform.delete(platform);
            throw err;
          });
        prodTransformByPlatform.set(platform, pending);
      }
      return pending;
    }
    return Promise.resolve(originalGetTransformOptions(entryPoints, transformOptions, getDependenciesOf)).then(
      (options) => withNativeInlineRequires(options, platform),
    );
  };
}

module.exports = nativeWindConfig;
