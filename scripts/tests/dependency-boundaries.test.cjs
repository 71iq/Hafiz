const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { describe, test } = require("node:test");

const root = path.resolve(__dirname, "../..");
const cli = fs.realpathSync(path.join(root, "node_modules/.bin/depcruise"));
const fixtureRoot = path.join(root, ".refactor-baseline/boundary-test-fixtures");
fs.mkdirSync(fixtureRoot, { recursive: true });
const configPaths = {
  web: path.join(root, ".dependency-cruiser.cjs"),
  android: path.join(root, ".dependency-cruiser.android.cjs"),
  ios: path.join(root, ".dependency-cruiser.ios.cjs"),
};
const CONCURRENCY = Math.min(6, os.availableParallelism ? os.availableParallelism() : os.cpus().length);

function fixture() {
  const directory = fs.mkdtempSync(path.join(fixtureRoot, "run-"));
  const files = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } } }),
    "app/entry.ts":
      'import "@/lib/select"; import "@/lib/shared"; import "@/lib/cross"; import "@/lib/module"; import "@/lib/public-feature"; import "@/lib/supabase-feature"; import "@/lib/quranXcom-frontend-next/feature"; import "../assets/sentinel"; import "../public/sentinel"; import "../supabase/sentinel";',
    "app/route.ts": "export const route = 1;",
    "components/ui/allowed.ts": 'import "../../lib/child";',
    "lib/select.ts": "export const selected = 1;",
    "lib/select.web.ts": "export const selected = 2;",
    "lib/select.native.ts": "export const selected = 3;",
    "lib/select.android.ts": "export const selected = 4;",
    "lib/select.ios.ts": "export const selected = 5;",
    "lib/shared.ts": "export const value = 1;",
    "lib/shared.native.ts": "export const value = 2;",
    "lib/cross.ts": "export const value = 1;",
    "lib/cross.web.tsx": "export const value = 2;",
    "lib/cross.native.tsx": "export const value = 3;",
    "lib/module.mjs": "export const value = 1;",
    "lib/module.web.mjs": "export const value = 2;",
    "lib/module.native.mjs": "export const value = 3;",
    "lib/public-feature.ts": 'import "./child";',
    "lib/supabase-feature.ts": 'import "./child";',

    "lib/quranXcom-frontend-next/feature.ts": 'import "../child";',
    "lib/child.ts": "export const value = 1;",
    "assets/sentinel.ts": "export const value = 1;",
    "public/sentinel.ts": "export const value = 1;",
    "supabase/sentinel.ts": "export const value = 1;",
  };
  for (const [name, contents] of Object.entries(files)) write(directory, name, contents);
  return directory;
}

function write(directory, name, contents) {
  const target = path.join(directory, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function runDepcruise(directory, platform, outputType) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        cli,
        "app",
        "components",
        "lib",
        "--config",
        configPaths[platform],
        "--output-type",
        outputType,
        "--no-ignore-known",
        "--no-cache",
      ],
      { cwd: directory, stdio: ["ignore", "pipe", "pipe"] },
    );
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`depcruise (${platform}, ${outputType}) timed out`));
    }, 60000);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({
        status,
        signal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

async function cruise(directory, platform) {
  const [result, gate] = await Promise.all([
    runDepcruise(directory, platform, "json"),
    runDepcruise(directory, platform, "err"),
  ]);
  fs.writeFileSync(path.join(directory, "graph.json"), result.stdout || "");
  fs.writeFileSync(path.join(directory, "graph.stderr"), result.stderr || "");
  assert.ok(result.stdout, result.stderr);
  fs.writeFileSync(path.join(directory, "check.log"), (gate.stdout || "") + (gate.stderr || ""));
  assert.equal(gate.signal, null);
  return { status: gate.status, graph: JSON.parse(result.stdout) };
}

function dependencies(graph, source) {
  const module = graph.modules.find((entry) => entry.source === source);
  assert.ok(module, `Missing source ${source}`);
  return module.dependencies;
}

describe("dependency boundaries", { concurrency: CONCURRENCY }, () => {
  for (const platform of ["web", "android", "ios"]) {
    test(`${platform} resolves platform, native fallback, source order and legitimate source names`, async (t) => {
      const directory = fixture();
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      const { status, graph } = await cruise(directory, platform);
      assert.equal(status, 0);
      assert.deepEqual(graph.summary.violations, []);
      const imports = dependencies(graph, "app/entry.ts");
      function target(name) {
        const dependency = imports.find((entry) => entry.module === name);
        assert.ok(dependency, `Missing dependency ${name}`);
        assert.equal(dependency.couldNotResolve, false);
        return dependency.resolved;
      }
      assert.equal(target("@/lib/select"), `lib/select.${platform}.ts`);
      assert.equal(target("@/lib/shared"), platform === "web" ? "lib/shared.ts" : "lib/shared.native.ts");
      assert.equal(target("@/lib/cross"), "lib/cross.ts");
      assert.equal(target("@/lib/module"), platform === "web" ? "lib/module.web.mjs" : "lib/module.native.mjs");
      for (const source of [
        "lib/public-feature.ts",
        "lib/supabase-feature.ts",
        "lib/quranXcom-frontend-next/feature.ts",
      ]) {
        assert.ok(dependencies(graph, source).some((entry) => entry.resolved === "lib/child.ts"));
      }
      assert.ok(!graph.modules.some((entry) => /^(assets|public|supabase)\//.test(entry.source)));
      const incompatible =
        platform === "web"
          ? /\.(native|android|ios)\./
          : platform === "android"
            ? /\.(web|ios)\./
            : /\.(web|android)\./;
      assert.ok(!graph.modules.some((entry) => incompatible.test(entry.source)));
    });

    test(`${platform} rejects domain and shared UI imports of routes`, async (t) => {
      const directory = fixture();
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      write(directory, "lib/illegal.ts", 'import "../app/route";');
      write(directory, "components/ui/illegal.ts", 'import "../../app/route";');
      const { status, graph } = await cruise(directory, platform);
      assert.equal(status, 2);
      const rules = graph.summary.violations.map((entry) => entry.rule.name);
      assert.ok(rules.includes("domain-does-not-import-routes"));
      assert.ok(rules.includes("ui-primitives-do-not-import-routes"));
    });

    test(`${platform} rejects a new cycle`, async (t) => {
      const directory = fixture();
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      write(directory, "lib/cycle-a.ts", 'import "./cycle-b";');
      write(directory, "lib/cycle-b.ts", 'import "./cycle-a";');
      const { status, graph } = await cruise(directory, platform);
      assert.equal(status, 1);
      assert.ok(
        graph.summary.violations.some((entry) => entry.rule.name === "no-cycles" && entry.rule.severity === "error"),
      );
    });

    test(`${platform} rejects an unresolved module`, async (t) => {
      const directory = fixture();
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      write(directory, "lib/missing.ts", 'import "./not-existing";');
      const { status, graph } = await cruise(directory, platform);
      assert.equal(status, 1);
      assert.ok(graph.summary.violations.some((entry) => entry.rule.name === "no-unresolved"));
    });
  }
});
