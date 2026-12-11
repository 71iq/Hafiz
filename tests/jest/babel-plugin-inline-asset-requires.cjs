"use strict";

/**
 * Jest-only Babel plugin that inlines static binary asset `require("./...")` calls at transform time.
 *
 * Without this, Jest's ScriptTransformer reads every required `.webp`, `.riv`, `.ttf`, `.otf`,
 * `.png`, `.mp3`, `.wav`, etc. (500 MB across `assets/zayt/` and `assets/fonts/`) from disk as a
 * UTF-8 string and SHA1-hashes the entire binary before `assetFileTransformer` discards the bytes
 * and returns `{ testUri }` or `1`. Inlining preserves identical runtime values and distinct object
 * identity while eliminating hundreds of megabytes of I/O, hashing, and V8 heap churn per suite.
 */
const fs = require("node:fs");
const path = require("node:path");

const RN_ASSET_RE = /\.(bmp|gif|jpg|jpeg|mp4|png|psd|svg|webp|riv)$/i;
const EXPO_ASSET_RE = /\.(m4v|mov|mpeg|mpg|webm|aac|aiff|caf|m4a|mp3|wav|otf|ttf|zip|heic|avif|db)$/i;
const RN_TRANSFORMER_DIR = path.dirname(require.resolve("react-native/jest/assetFileTransformer.js"));

module.exports = function inlineAssetRequires({ types: t }) {
  return {
    name: "inline-asset-requires-for-jest",
    visitor: {
      CallExpression(nodePath, state) {
        if (!t.isIdentifier(nodePath.node.callee, { name: "require" })) return;
        if (nodePath.node.arguments.length !== 1) return;
        const [arg] = nodePath.node.arguments;
        if (!t.isStringLiteral(arg)) return;
        const spec = arg.value;
        if (!spec.startsWith(".")) return;

        const isRn = RN_ASSET_RE.test(spec);
        const isExpo = !isRn && EXPO_ASSET_RE.test(spec);
        if (!isRn && !isExpo) return;

        const filename = state.filename;
        if (!filename) return;
        const resolved = path.resolve(path.dirname(filename), spec);
        if (!fs.existsSync(resolved)) return;

        if (isRn) {
          const testUri = path.relative(RN_TRANSFORMER_DIR, resolved).replace(/\\/g, "/");
          nodePath.replaceWith(
            t.objectExpression([t.objectProperty(t.identifier("testUri"), t.stringLiteral(testUri))]),
          );
        } else {
          nodePath.replaceWith(t.numericLiteral(1));
        }
      },
    },
  };
};
