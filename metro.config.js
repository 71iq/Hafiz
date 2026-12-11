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
      zodUnusedShim: fs.readFileSync(path.join(__dirname, "scripts/metro-zod-unused.mjs"), "utf8"),
      zodJsonSchemaShim: fs.readFileSync(path.join(__dirname, "scripts/metro-zod-json-schema.mjs"), "utf8"),
      supabaseRealtimeShim: fs.readFileSync(path.join(__dirname, "scripts/metro-supabase-realtime.mjs"), "utf8"),
      icebergShim: fs.readFileSync(path.join(__dirname, "scripts/metro-iceberg-stub.mjs"), "utf8"),
      expoDevtoolsShim: fs.readFileSync(path.join(__dirname, "scripts/metro-expo-devtools-stub.mjs"), "utf8"),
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

// zod's entry re-exports its error messages in 64 languages (208 KB) as `z.locales`, plus unused
// compiler and JSON-Schema helpers (44 KB). Hafiz never reads those namespaces, and Metro cannot
// drop unused re-exports, so we redirect them to minimal shims.
const ZOD_LOCALE_INDEX = "../locales/index.js";
const ZOD_REEXPORTERS = /[\\/]node_modules[\\/]zod[\\/]v4[\\/](?:classic[\\/]external|core[\\/]index)\.js$/;
const ZOD_CORE_INDEX = /[\\/]node_modules[\\/]zod[\\/]v4[\\/]core[\\/]index\.js$/;
const ZOD_CLASSIC_EXTERNAL = /[\\/]node_modules[\\/]zod[\\/]v4[\\/]classic[\\/]external\.js$/;
const ZOD_TO_JSON_SCHEMA_ORIGIN = /[\\/]node_modules[\\/]zod[\\/]v4[\\/](?:core[\\/](?:index|json-schema-processors)|classic[\\/]schemas)\.js$/;
const SUPABASE_CLIENT_ORIGIN = /[\\/]node_modules[\\/]@supabase[\\/]supabase-js[\\/]/;
const SUPABASE_STORAGE_ORIGIN = /[\\/]node_modules[\\/]@supabase[\\/]storage-js[\\/]/;
const SQLITE_DEVTOOLS_ORIGIN = /[\\/]node_modules[\\/]expo-sqlite[\\/]build[\\/]SQLiteDevToolsClient\.js$/;
const zodEnglishLocale = path.join(__dirname, "scripts/metro-zod-locales.mjs");
const zodUnusedShim = path.join(__dirname, "scripts/metro-zod-unused.mjs");
const zodJsonSchemaShim = path.join(__dirname, "scripts/metro-zod-json-schema.mjs");
const supabaseRealtimeShim = path.join(__dirname, "scripts/metro-supabase-realtime.mjs");
const icebergStub = path.join(__dirname, "scripts/metro-iceberg-stub.mjs");
const expoDevtoolsStub = path.join(__dirname, "scripts/metro-expo-devtools-stub.mjs");
const isProduction = process.env.NODE_ENV === "production";
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === ZOD_LOCALE_INDEX && ZOD_REEXPORTERS.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: zodEnglishLocale };
  }
  if (
    (moduleName === "./compile.js" || moduleName === "./json-schema-generator.js") &&
    ZOD_CORE_INDEX.test(context.originModulePath)
  ) {
    return { type: "sourceFile", filePath: zodUnusedShim };
  }
  if (moduleName === "./from-json-schema.js" && ZOD_CLASSIC_EXTERNAL.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: zodUnusedShim };
  }
  if (
    (moduleName === "./to-json-schema.js" || moduleName === "../core/to-json-schema.js") &&
    ZOD_TO_JSON_SCHEMA_ORIGIN.test(context.originModulePath)
  ) {
    return { type: "sourceFile", filePath: zodJsonSchemaShim };
  }
  if (moduleName === "@supabase/realtime-js" && SUPABASE_CLIENT_ORIGIN.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: supabaseRealtimeShim };
  }
  if (moduleName === "iceberg-js" && SUPABASE_STORAGE_ORIGIN.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: icebergStub };
  }
  if (isProduction && moduleName === "expo/devtools" && SQLITE_DEVTOOLS_ORIGIN.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: expoDevtoolsStub };
  }
  return context.resolveRequest(context, moduleName, platform);
};

// In production exports, react-native-css-interop otherwise runs Tailwind twice per entry (virtual
// module + filesystem write) and once more for the SSR server bundle (3x total). Using
// forceWriteFileSystem in production and coalescing concurrent non-dev getTransformOptions calls per
// platform compiles Tailwind exactly once with identical output.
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
