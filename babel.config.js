module.exports = function (api) {
  const isTest = api.env("test");
  // Metro bundles get the direct icon imports. Jest also announces itself as Metro (jest-expo), and
  // its mocks replace the package import, so tests keep that import as written.
  const bundling = api.caller((caller) => caller?.name === "metro") && !isTest;
  if (isTest) {
    return {
      overrides: [
        {
          // Project TS/TSX runs directly on modern Node in Jest: skip the 50+ Hermes/ES5
          // downleveling and Reanimated/worklets plugins while preserving NativeWind JSX and CJS.
          test: /\.[mc]?ts$/,
          exclude: /node_modules/,
          plugins: [
            ["@babel/plugin-transform-typescript", { isTSX: false, allowDeclareFields: true }],
            "./tests/jest/babel-plugin-inline-asset-requires.cjs",
            "@babel/plugin-transform-modules-commonjs",
          ],
        },
        {
          test: /\.tsx$/,
          exclude: /node_modules/,
          plugins: [
            ["@babel/plugin-transform-typescript", { isTSX: true, allowDeclareFields: true }],
            ["@babel/plugin-transform-react-jsx", { runtime: "automatic" }],
            "./tests/jest/babel-plugin-inline-asset-requires.cjs",
            "@babel/plugin-transform-modules-commonjs",
          ],
        },
        {
          // node_modules (React Native Flow sources, Expo packages) and plain JS files still use babel-preset-expo.
          exclude: /^(?!.*node_modules).*\.[mc]?tsx?$/,
          presets: [["babel-preset-expo", { jsxImportSource: "nativewind", reanimated: false, worklets: false }]],
        },
      ],
    };
  }
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }]],
    plugins: bundling ? ["./scripts/babel-plugin-direct-icon-imports.cjs"] : [],
  };
};
