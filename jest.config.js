const expoPreset = require("jest-expo/jest-preset");

const modulePathIgnorePatterns = [
  "<rootDir>/\\.refactor-baseline/",
  "<rootDir>/\\.ralph/",
  "<rootDir>/zayt/studio/",
];
const testPathIgnorePatterns = ["/node_modules/", "/tests/e2e/"];
const moduleNameMapper = {
  "^@/(.*)$": "<rootDir>/$1",
};
const transformIgnorePatterns = expoPreset.transformIgnorePatterns.map((pattern) =>
  pattern.replace("react-native|", "decode-uri-component|react-native|"),
);

// `.test.ts` suites that transitively load nativewind, Expo modules, or React Native internals run
// under the full `rn` (`jest-expo`) project; all other `.test.ts` suites run under the lightweight
// `node` project without booting React Native's setup environment.
const RN_TS_TEST_PATTERNS = [
  "auth-disabled\\.test\\.ts$",
  "auth-profile-store\\.test\\.ts$",
  "auth-runtime-store\\.test\\.ts$",
  "engagement-comeback\\.test\\.ts$",
  "engagement-long-term\\.test\\.ts$",
  "engagement-timing\\.test\\.ts$",
  "hifz-core\\.test\\.ts$",
  "i18n-and-catalog\\.test\\.ts$",
  "mushaf-core\\.test\\.ts$",
  "notifications-native-platform\\.test\\.ts$",
  "notifications-schedule\\.test\\.ts$",
  "progress-and-achievements\\.test\\.ts$",
  "schema-and-migrations\\.test\\.ts$",
  "session-end-logic\\.test\\.ts$",
  "study-boundaries\\.test\\.ts$",
  "utils-and-helpers\\.test\\.ts$",
];

const expoBabelTransform = expoPreset.transform["\\.[jt]sx?$"];
const expoBabelOptions = Array.isArray(expoBabelTransform) ? expoBabelTransform[1] : undefined;

module.exports = {
  // Keep top-level modulePathIgnorePatterns for scripts/tests/jest-config.test.cjs and root discovery.
  modulePathIgnorePatterns,
  maxWorkers: "50%",
  workerIdleMemoryLimit: "1024MB",
  projects: [
    {
      displayName: "node",
      globals: { __DEV__: true },
      haste: expoPreset.haste,
      resolver: expoPreset.resolver,
      testEnvironment: "<rootDir>/tests/jest/fast-env.cjs",
      setupFilesAfterEnv: ["<rootDir>/tests/jest/setup-node.ts"],
      transform: { "\\.[jt]sx?$": "<rootDir>/tests/jest/fast-babel-transformer.cjs" },
      transformIgnorePatterns,
      moduleNameMapper,
      modulePathIgnorePatterns,
      testMatch: ["<rootDir>/tests/**/*.test.ts"],
      testPathIgnorePatterns: [...testPathIgnorePatterns, ...RN_TS_TEST_PATTERNS],
    },
    {
      displayName: "rn",
      preset: "jest-expo",
      testEnvironment: "<rootDir>/tests/jest/fast-env.cjs",
      transformIgnorePatterns,
      transform: {
        ...expoPreset.transform,
        "\\.[jt]sx?$": expoBabelOptions
          ? ["<rootDir>/tests/jest/fast-babel-transformer.cjs", expoBabelOptions]
          : "<rootDir>/tests/jest/fast-babel-transformer.cjs",
        "\\.riv$": "react-native/jest/assetFileTransformer.js",
      },
      moduleNameMapper,
      modulePathIgnorePatterns,
      setupFilesAfterEnv: ["<rootDir>/tests/jest/setup.ts"],
      testMatch: [
        "<rootDir>/tests/**/*.test.tsx",
        ...RN_TS_TEST_PATTERNS.map((pattern) => `<rootDir>/tests/unit/${pattern.replace(/\\\\\./g, ".").replace(/\\\./g, ".").replace(/\$$/, "")}`),
      ],
      testPathIgnorePatterns,
    },
  ],
};
