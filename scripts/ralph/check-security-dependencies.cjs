// Verify the dependency instances used by the existing devtools.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");

async function main() {
  const reactNative = createRequire(require.resolve("react-native/package.json"));
  const devtools = createRequire(reactNative.resolve("react-devtools-core/package.json"));
  assert.equal(devtools("shell-quote/package.json").version, "1.12.0");
  const quote = devtools("shell-quote").quote;
  // Only call the quoting function. Never execute its output in a shell.
  assert.throws(() => quote(["echo", "ok", { comment: "fixture" }, "a\nid;#"]), TypeError);
  console.log("Patched parent-resolved versions and safe quoting rejection passed.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
