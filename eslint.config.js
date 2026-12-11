const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");
const reactHooks = require("eslint-plugin-react-hooks");

const nodeGlobals = {
  __dirname: "readonly",
  __filename: "readonly",
  Buffer: "readonly",
  console: "readonly",
  exports: "readonly",
  module: "readonly",
  process: "readonly",
  require: "readonly",
};

module.exports = defineConfig([
  {
    ignores: [
      ".expo/**",
      ".ralph/**",
      ".refactor-baseline/**",
      ".agents/**",
      ".claude/**",
      "android/**",
      "assets/**",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
      "dist/**",
      "node_modules/**",
      "public/data/**",
      "quran.com-frontend-next/**",
      "supabase/functions/**",
      "web-build/**",
      "zayt/studio/**",
    ],
  },
  ...expoConfig.map((config) =>
    config.plugins?.["react-hooks"]
      ? {
          ...config,
          plugins: { ...config.plugins, "react-hooks": reactHooks },
          rules: { ...config.rules, ...reactHooks.configs.recommended.rules },
        }
      : config,
  ),
  {
    settings: {
      // Single-run CLI lint does not mutate files mid-process; prevent 30s ExportMap cache expiry.
      "import/cache": { lifetime: Infinity },
      // Try TypeScript path aliases (@/*) before falling back to node resolution across platform extensions.
      "import/resolver": {
        typescript: { alwaysTryTypes: false },
        node: {
          extensions: [
            ".ts",
            ".tsx",
            ".js",
            ".jsx",
            ".mjs",
            ".cjs",
            ".json",
            ".web.ts",
            ".web.tsx",
            ".native.ts",
            ".native.tsx",
            ".android.ts",
            ".android.tsx",
            ".ios.ts",
            ".ios.tsx",
          ],
        },
      },
    },
    rules: {
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      "import/no-unresolved": [
        "error",
        {
          ignore: ["^https://", "^sharp$"],
        },
      ],
      "react-hooks/immutability": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/purity": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
      "react/no-unescaped-entities": "off",
    },
  },
  {
    files: ["tests/**/*.{js,jsx,ts,tsx}"],
    rules: {
      "react/display-name": "off",
    },
  },
  {
    files: ["*.config.js", "scripts/**/*.{js,mjs,cjs}", "tests/jest/*.cjs"],
    languageOptions: {
      globals: nodeGlobals,
    },
  },
]);
