"use strict";

/**
 * Fast Jest Babel transformer wrapper.
 *
 * `babel-jest`'s `getCacheKey` invokes `@babel/core`'s `loadPartialConfig` on every required
 * module before Jest checks its disk transform cache, re-evaluating `babel.config.js` and
 * walking directories hundreds of times per test suite. Hashing our static Babel config and
 * local plugin files once per worker avoids loading `@babel/core` altogether on cache hits
 * while delegating every cache miss directly to `babel-jest` for identical transform output.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");

function readIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

const STATIC_FINGERPRINT = crypto
  .createHash("sha1")
  .update(readIfExists(__filename))
  .update("\0")
  .update(readIfExists(path.join(ROOT, "babel.config.js")))
  .update("\0")
  .update(readIfExists(path.join(__dirname, "babel-plugin-inline-asset-requires.cjs")))
  .update("\0")
  .update(require.resolve("react-native/jest/assetFileTransformer.js"))
  .update("\0")
  .update(process.version)
  .update("\0")
  .update(process.env.NODE_ENV ?? "")
  .update("\0")
  .update(process.env.BABEL_ENV ?? "")
  .digest("hex");

function createTransformer(userOptions) {
  const optionsHash = crypto
    .createHash("sha1")
    .update(STATIC_FINGERPRINT)
    .update("\0")
    .update(JSON.stringify(userOptions ?? {}))
    .digest("hex");

  let delegate = null;
  function getDelegate() {
    if (!delegate) {
      const babelJest = require("babel-jest");
      const factory = babelJest.createTransformer || babelJest.default?.createTransformer;
      delegate = factory(userOptions);
    }
    return delegate;
  }

  return {
    canInstrument: true,
    getCacheKey(sourceText, sourcePath, transformOptions) {
      const { config, configString, instrument } = transformOptions;
      return crypto
        .createHash("sha1")
        .update(optionsHash)
        .update("\0")
        .update(sourceText)
        .update("\0")
        .update(path.relative(config.rootDir, sourcePath))
        .update("\0")
        .update(configString)
        .update("\0")
        .update(instrument ? "1" : "0")
        .update("\0")
        .update(transformOptions.supportsStaticESM ? "1" : "0")
        .digest("hex")
        .substring(0, 32);
    },
    process(sourceText, sourcePath, transformOptions) {
      return getDelegate().process(sourceText, sourcePath, transformOptions);
    },
  };
}

module.exports = {
  ...createTransformer(),
  createTransformer,
};
