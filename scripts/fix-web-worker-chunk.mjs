import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DEF_RE = /^__d\(function\([^)]*\)\{[\s\S]*\},\s*(\d+)\s*,\s*\[([\d,\s]*)\]\);$/;
const BOOT_CALL_RE = /^__r\((\d+)\);$/;

/**
 * Parse top-level Metro `__d(function(...){...},ID,[deps]);` lines from a minified production chunk.
 * Metro emits one module definition per line in exported web bundles.
 */
function parseTopLevelModules(source) {
  const modules = new Map();
  for (const line of source.split("\n")) {
    if (!line.startsWith("__d(")) continue;
    const match = MODULE_DEF_RE.exec(line);
    if (!match) continue;
    const id = Number(match[1]);
    const deps = match[2].trim() ? match[2].split(",").map((part) => Number(part.trim())) : [];
    modules.set(id, { line, deps });
  }
  return modules;
}

/**
 * When Expo Router web `asyncRoutes` splits chunks, Metro's common-chunk extractor can hoist
 * shared modules (such as `expo-sqlite`'s `web/utils` helpers) out of `worker-*.js` into
 * `__common-*.js`. Because a Web Worker executes only its own script and never loads
 * `__common-*.js`, those hoisted definitions must be inlined back into `worker-*.js` before `__r(...)`.
 */
export function inlineMissingWorkerModules(distDir) {
  const jsDir = path.join(distDir, "_expo", "static", "js", "web");
  if (!fs.existsSync(jsDir)) return { workersPatched: 0, modulesInlined: 0 };

  const files = fs.readdirSync(jsDir).filter((name) => name.endsWith(".js"));
  const workerFiles = files.filter((name) => /^worker-[^/]+\.js$/.test(name));
  if (workerFiles.length === 0) return { workersPatched: 0, modulesInlined: 0 };

  let sharedModules = null;
  const loadSharedModules = () => {
    if (sharedModules) return sharedModules;
    sharedModules = new Map();
    for (const file of files) {
      if (workerFiles.includes(file)) continue;
      const parsed = parseTopLevelModules(fs.readFileSync(path.join(jsDir, file), "utf8"));
      for (const [id, mod] of parsed) {
        if (!sharedModules.has(id)) sharedModules.set(id, mod);
      }
    }
    return sharedModules;
  };

  let workersPatched = 0;
  let modulesInlined = 0;

  for (const workerFile of workerFiles) {
    const workerPath = path.join(jsDir, workerFile);
    const workerSrc = fs.readFileSync(workerPath, "utf8");
    const workerLines = workerSrc.split("\n");
    const workerModules = parseTopLevelModules(workerSrc);

    const queue = [];
    const missing = new Map();
    const enqueueIfMissing = (id) => {
      if (!workerModules.has(id) && !missing.has(id)) {
        missing.set(id, null);
        queue.push(id);
      }
    };

    for (const { deps } of workerModules.values()) {
      for (const depId of deps) enqueueIfMissing(depId);
    }
    for (const line of workerLines) {
      const boot = BOOT_CALL_RE.exec(line);
      if (boot) enqueueIfMissing(Number(boot[1]));
    }

    if (queue.length === 0) continue;

    const catalog = loadSharedModules();
    const orderedIds = [];
    while (queue.length > 0) {
      const id = queue.shift();
      const def = catalog.get(id);
      if (!def) {
        throw new Error(`[fix-web-worker-chunk] ${workerFile} requires module ${id}, which was not found in ${jsDir}`);
      }
      missing.set(id, def.line);
      orderedIds.push(id);
      for (const depId of def.deps) enqueueIfMissing(depId);
    }

    const insertIdx = workerLines.findIndex((line) => BOOT_CALL_RE.test(line));
    const injectedLines = orderedIds.map((id) => missing.get(id));
    if (insertIdx >= 0) {
      workerLines.splice(insertIdx, 0, ...injectedLines);
    } else {
      workerLines.push(...injectedLines);
    }

    fs.writeFileSync(workerPath, workerLines.join("\n"), "utf8");
    workersPatched += 1;
    modulesInlined += orderedIds.length;
  }

  return { workersPatched, modulesInlined };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const distDir = path.resolve(process.argv[2] || "dist");
  const { workersPatched, modulesInlined } = inlineMissingWorkerModules(distDir);
  if (workersPatched > 0) {
    console.log(
      `[fix-web-worker-chunk] Inlined ${modulesInlined} shared module(s) into ${workersPatched} worker chunk(s)`,
    );
  }
}
