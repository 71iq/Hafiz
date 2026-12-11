const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const vm = require("node:vm");
const { once } = require("node:events");
const Module = require("node:module");
const { createRequire } = Module;
const { spawn } = require("node:child_process");
const { describe, test } = require("node:test");

const root = process.cwd();
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

function runNodeAsync(args, label, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=128", ...args], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${label}: timed out`));
    }, opts.timeout ?? 5000);
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`${label}: ${e.message}`));
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      const stderr = Buffer.concat(err).toString("utf8");
      if (status !== 0) reject(new Error(`${label}: ${stderr}`));
      else resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

// --- brace-expansion ---
{
  const copies = Object.keys(lock.packages).filter((n) => n.endsWith("/brace-expansion"));
  assert.ok(copies.length > 0, "No locked brace-expansion copies were checked");
  const probe = String.raw`
    const assert = require("node:assert/strict");
    const v = require(process.argv[1]);
    const expand = typeof v === "function" ? v : v.expand;
    assert.equal(typeof expand, "function");
    for (const [input, expected] of [
      ["x{a,b}y", ["xay", "xby"]],
      ["a{b,c{d,e}}f", ["abf", "acdf", "acef"]],
      ["{01..03}", ["01", "02", "03"]],
      ["file{a,b}/{1..2}.txt", ["filea/1.txt", "filea/2.txt", "fileb/1.txt", "fileb/2.txt"]],
    ]) assert.deepEqual(expand(input), expected);
    let deep;
    try {
      const values = expand("{".repeat(3200) + "a,b" + "}".repeat(3200));
      deep = { ok: Array.isArray(values) && values.every((x) => typeof x === "string"), count: values.length };
    } catch (e) { deep = { ok: false, error: e.name, message: e.message }; }
    console.log(JSON.stringify({ normal: true, deep }));
  `;
  const resultsPromise = Promise.all(
    copies.map(async (name) => ({
      path: name,
      version: lock.packages[name].version,
      ...JSON.parse(await runNodeAsync(["--stack_size=984", "-e", probe, path.join(root, name)], name)),
    })),
  );
  test("brace-expansion: valid expansion and bounded nesting across all locked copies", async () => {
    const results = await resultsPromise;
    assert.ok(results.every((r) => r.normal));
    assert.deepEqual(results.filter((r) => !r.deep.ok), []);
  });
}

// --- nanoid ---
{
  const copies = Object.keys(lock.packages).filter((n) => n.endsWith("/nanoid"));
  assert.ok(copies.length > 0, "No locked nanoid copies were checked");
  const variants = [
    "index.cjs", "index.js", "index.browser.cjs", "index.browser.js",
    "async/index.cjs", "async/index.js", "async/index.browser.cjs", "async/index.browser.js",
    "non-secure/index.cjs", "non-secure/index.js",
  ];
  const probe = String.raw`
    (async () => {
      const assert = require("node:assert/strict");
      const path = require("node:path");
      const { pathToFileURL } = require("node:url");
      const crypto = require("node:crypto");
      const copyDir = process.argv[1];
      const variants = JSON.parse(process.argv[2]);
      const loaded = [];
      for (const variant of variants) {
        const file = path.join(copyDir, variant);
        const value = file.endsWith(".cjs") ? require(file) : await import(pathToFileURL(file).href);
        loaded.push({ variant, value });
      }
      const results = [];
      for (const { variant, value } of loaded) {
        try {
          assert.equal((await value.nanoid()).length, 21);
          for (const size of [1, 6, 21]) {
            const id = await value.nanoid(size);
            assert.equal(id.length, size);
            assert.match(id, /^[A-Za-z0-9_-]+$/);
            const custom = await value.customAlphabet("abc", size)();
            assert.equal(custom.length, size);
            assert.match(custom, /^[abc]+$/);
          }
          if (value.customRandom) assert.equal(value.customRandom("abc", 6, (s) => new Uint8Array(s))(), "aaaaaa");
          results.push({ variant, mode: "normal", group: "normal", ok: true });
        } catch (e) {
          results.push({ variant, mode: "normal", group: "normal", ok: false, error: e.name, message: e.message });
        }
      }
      const deny = () => { throw new Error("Invalid size must not request random bytes"); };
      Math.random = deny;
      crypto.randomFillSync = deny;
      crypto.randomFill = deny;
      globalThis.crypto.getRandomValues = deny;
      for (const { variant, value } of loaded) {
        const modes = ["alphabet-default-zero", "alphabet-explicit-zero"];
        if (!variant.includes("/")) modes.push("random-default-zero", "random-explicit-zero");
        if (variant.startsWith("non-secure/")) modes.push("nanoid-negative", "alphabet-default-negative", "alphabet-explicit-negative");
        const cases = {
          "alphabet-default-zero": () => value.customAlphabet("abc", 0)(),
          "alphabet-explicit-zero": () => value.customAlphabet("abc", 21)(0),
          "random-default-zero": () => value.customRandom("abc", 0, deny)(),
          "random-explicit-zero": () => value.customRandom("abc", 21, deny)(0),
          "nanoid-negative": () => value.nanoid(-1),
          "alphabet-default-negative": () => value.customAlphabet("abc", -1)(),
          "alphabet-explicit-negative": () => value.customAlphabet("abc", 21)(-1),
        };
        for (const mode of modes) {
          const group = mode.endsWith("negative") ? "negative" : "zero";
          try {
            assert.equal(await cases[mode](), "");
            results.push({ variant, mode, group, ok: true });
          } catch (e) {
            results.push({ variant, mode, group, ok: false, error: e.name, message: e.message });
          }
        }
      }
      console.log(JSON.stringify(results));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `;
  const resultsPromise = Promise.all(
    copies.map(async (copy) => {
      const out = await runNodeAsync(["-e", probe, path.join(root, copy), JSON.stringify(variants)], copy);
      return JSON.parse(out).map((r) => ({ copy, ...r }));
    }),
  ).then((lists) => lists.flat());
  for (const group of ["normal", "zero", "negative"]) {
    test(`nanoid ${group} behavior across locked CJS, ESM, browser and async variants`, async () => {
      const selected = (await resultsPromise).filter((r) => r.group === group);
      assert.ok(selected.length > 0, `No ${group} checks ran`);
      assert.deepEqual(selected.filter((r) => !r.ok), []);
    });
  }
}

// --- js-yaml ---
{
  const copies = Object.keys(lock.packages).filter((n) => n.endsWith("/js-yaml"));
  assert.ok(copies.length > 0, "No locked YAML parser copies were checked");
  const probe = String.raw`
    (async () => {
      const assert = require("node:assert/strict");
      const { pathToFileURL } = require("node:url");
      const [file, major] = [process.argv[1], Number(process.argv[2])];
      const yaml = file.endsWith(".mjs") ? await import(pathToFileURL(file).href) : require(file);
      const parsers = major === 3 ? ["load", "safeLoad"] : ["load"];
      const results = [];
      const check = (group, api, fn) => {
        try { fn(); results.push({ group, api, ok: true }); }
        catch (e) { results.push({ group, api, ok: false, error: e.message }); }
      };
      for (const api of parsers) {
        const load = yaml[api];
        check("semantics", api, () => {
          const value = { title: "نص عربي", flags: [true, false], empty: null, count: 7 };
          assert.deepEqual(load((api === "safeLoad" ? yaml.safeDump : yaml.dump)(value)), value);
          assert.deepEqual(load("base: &b { color: blue, n: 1 }\nitem: { <<: *b, n: 2 }\n").item, { color: "blue", n: 2 });
          assert.deepEqual(load("!!omap\n- constructor: 1\n- __proto__: 2\n- toString: 3\n").map(Object.keys), [["constructor"], ["__proto__"], ["toString"]]);
          assert.throws(() => load("!!omap\n- a: 1\n- a: 2\n"), { name: "YAMLException" });
        });
        check("merge-budget", api, () => {
          const src = "a: &a { value: 1 }\nb: { <<: *a }\n";
          assert.deepEqual(load(src, { maxTotalMergeKeys: 2 }).b, { value: 1 });
          assert.throws(() => load(src, { maxTotalMergeKeys: 1 }), /maxTotalMergeKeys/);
          const chain = ["a0: &a0 { k0: 0 }"];
          for (let i = 1; i < 160; i++) chain.push("a" + i + ": &a" + i + " { <<: *a" + (i - 1) + ", k" + i + ": " + i + " }");
          assert.throws(() => load(chain.join("\n")), /maxTotalMergeKeys/);
        });
        check("empty-merge-budget", api, () => {
          const src = "a: &a {}\nb: { <<: [*a, *a, *a] }\n";
          assert.deepEqual(load(src, { maxTotalMergeKeys: 3 }).b, {});
          assert.throws(() => load(src, { maxTotalMergeKeys: 2 }), /maxTotalMergeKeys/);
        });
        check("ordered-map-work", api, () => {
          const count = 64;
          const pairs = Array.from({ length: count }, (_, i) => ({ ["__rf092_" + i]: i }));
          const src = "!!omap\n" + pairs.map((_, i) => "- __rf092_" + i + ": " + i).join("\n");
          const orig = Array.prototype.indexOf;
          let scanned = 0;
          try {
            Array.prototype.indexOf = function (k, ...rest) {
              if (typeof k === "string" && k.startsWith("__rf092_")) scanned += this.length;
              return Reflect.apply(orig, this, [k, ...rest]);
            };
            assert.deepEqual(load(src), pairs);
          } finally { Array.prototype.indexOf = orig; }
          assert.ok(scanned <= count * 4, "Ordered-map membership scanned " + scanned + " entries for " + count + " keys");
        });
      }
      check("semantics", "loadAll", () => {
        const src = "a: 1\n---\nb: [2, 3]\n";
        assert.deepEqual(yaml.loadAll(src), [{ a: 1 }, { b: [2, 3] }]);
        if (major === 3) assert.deepEqual(yaml.safeLoadAll(src), [{ a: 1 }, { b: [2, 3] }]);
      });
      console.log(JSON.stringify(results));
    })().catch((e) => { console.error(e); process.exitCode = 1; });
  `;
  const yamlJobs = [];
  for (const copy of copies) {
    const major = Number(lock.packages[copy].version.split(".")[0]);
    assert.ok(major === 3 || major === 4, `${copy}: review the regression before a YAML major migration`);
    const variants = ["index.js", "dist/js-yaml.js", "dist/js-yaml.min.js", ...(major === 4 ? ["dist/js-yaml.mjs"] : [])];
    for (const variant of variants) {
      yamlJobs.push(
        runNodeAsync(["-e", probe, path.join(root, copy, variant), String(major)], `${copy} ${variant}`).then((out) =>
          JSON.parse(out).map((r) => ({ copy, variant, ...r })),
        ),
      );
    }
  }
  const resultsPromise = Promise.all(yamlJobs).then((lists) => lists.flat());
  for (const group of ["semantics", "merge-budget", "empty-merge-budget", "ordered-map-work"]) {
    test(`YAML ${group} across every locked CJS, UMD and supported ESM variant`, async () => {
      const selected = (await resultsPromise).filter((r) => r.group === group);
      assert.ok(selected.length > 0, `No ${group} checks ran`);
      assert.deepEqual(selected.filter((r) => !r.ok), []);
    });
  }
}

// --- @xmldom/xmldom & @expo/plist ---
{
  const copies = Object.entries(lock.packages).filter(([n]) => n.endsWith("/@xmldom/xmldom"));
  assert.equal(copies.length, 2, "Review the XML consumer inventory before changing its scope");
  for (const [name, metadata] of copies) {
    const entry = require.resolve(path.join(root, name));
    const { DOMParser, XMLSerializer } = require(entry);
    const minor = metadata.version.split(".")[1];
    test(`XML semantics, inherited namespaces, bounded recovery/normalization and lock version (${name})`, async () => {
      const source = '<r xmlns:p="urn:parent" label="حافظ &amp; test"><p:item id="7">A &lt; B</p:item><child xmlns:p="urn:child"><p:item/></child></r>';
      const doc = new DOMParser().parseFromString(source, "application/xml");
      assert.equal(doc.documentElement.getAttribute("label"), "حافظ & test");
      const nodes = doc.getElementsByTagName("p:item");
      assert.equal(nodes.length, 2);
      assert.equal(nodes.item(0).namespaceURI, "urn:parent");
      assert.equal(nodes.item(1).namespaceURI, "urn:child");
      assert.equal(nodes.item(0).textContent, "A < B");
      assert.equal(new XMLSerializer().serializeToString(doc), source);

      const manifest = new DOMParser().parseFromString(fs.readFileSync("android/app/src/main/AndroidManifest.xml", "utf8"), "application/xml");
      assert.equal(manifest.documentElement.tagName, "manifest");
      assert.ok(manifest.getElementsByTagName("application").length > 0);

      const nested = Array.from({ length: 512 }, (_, i) => `<a xmlns:p${i}="urn:${i}">`).join("") + "<p0:leaf/>" + "</a>".repeat(512);
      const nestedDoc = new DOMParser().parseFromString(nested, "application/xml");
      assert.equal(nestedDoc.getElementsByTagName("p0:leaf").item(0).namespaceURI, "urn:0");
      assert.equal(new XMLSerializer().serializeToString(nestedDoc), nested);

      const probes = [
        `const {DOMParser}=require(process.argv[1]);const p=new DOMParser(process.argv[2]==='8'?{errorHandler:{warning(){},error(){},fatalError(){}}}:{onError(){}});try{p.parseFromString('<r></'+' '.repeat(1024*1024)+'x>','application/xml');}catch{}process.stdout.write('completed');`,
        `const assert=require('node:assert/strict');const {DOMParser}=require(process.argv[1]);const p=new DOMParser(process.argv[2]==='8'?{errorHandler:{warning(){},error(){},fatalError(){}}}:{onError(){}});const s='<r>'+'<'.repeat(512)+'></r>';let scans=0;const c=String.prototype.charAt;let d;try{String.prototype.charAt=function(i){if(this.length===s.length)scans++;return c.call(this,i);};d=p.parseFromString(s,'application/xml');}finally{String.prototype.charAt=c;}assert.equal(d.documentElement.textContent,'<'.repeat(512)+'>');assert.ok(scans<=s.length*4,'Excessive scan: '+scans);process.stdout.write('completed');`,
        `const assert=require('node:assert/strict');const {DOMParser}=require(process.argv[1]);const d=new DOMParser().parseFromString('<r><before/><!--keep--></r>','application/xml');const r=d.documentElement;const f=d.createTextNode('ح');r.appendChild(f);for(let i=1;i<512;i++)r.appendChild(d.createTextNode('ح'));let copies=0;const a=f.appendData;f.appendData=function(t){copies+=this.data.length+t.length;return a.call(this,t);};try{r.normalize();}finally{delete f.appendData;}assert.equal(r.lastChild,f);assert.equal(f.data,'ح'.repeat(512));assert.equal(r.childNodes.length,3);assert.equal(r.firstChild.tagName,'before');assert.equal(r.childNodes.item(1).data,'keep');assert.ok(copies<=1024,'Excessive copies: '+copies);process.stdout.write('completed');`,
      ];
      const probeResults = await Promise.all(probes.map((code) => runNodeAsync(["-e", code, entry, minor], name)));
      for (const output of probeResults) assert.equal(output, "completed");

      const actual = JSON.parse(fs.readFileSync(path.join(root, name, "package.json"), "utf8"));
      assert.equal(actual.version, metadata.version);
      assert.equal(actual.version, name === "node_modules/@xmldom/xmldom" ? "0.8.15" : "0.9.12");
    });
  }
  test("Expo plist consumer preserves its parse/build contract", () => {
    const expo = createRequire(require.resolve("expo/package.json"));
    const plist = expo("@expo/plist").default;
    const owner = createRequire(expo.resolve("@expo/plist"));
    const value = { CFBundleName: "Hafiz", nested: { title: "حافظ & text", enabled: true }, list: [1, "two", false] };
    const expected = Object.assign(Object.create(null), { ...value, nested: Object.assign(Object.create(null), value.nested) });
    assert.deepEqual(plist.parse(plist.build(value)), expected);
    assert.equal(owner("@xmldom/xmldom/package.json").version, "0.8.15");
  });
}

// --- ws ---
{
  const versions = {
    "node_modules/ws": "7.5.13",
    "node_modules/@supabase/realtime-js/node_modules/ws": "8.21.1",
    "node_modules/jsdom/node_modules/ws": "8.21.1",
    "node_modules/expo/node_modules/ws": "8.22.1",
  };
  const copies = Object.entries(lock.packages).filter(([n]) => n === "node_modules/ws" || n.endsWith("/node_modules/ws"));
  assert.deepEqual(copies.map(([n]) => n).sort(), Object.keys(versions).sort());

  const frame = (opcode, final, value = "") => {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    assert.ok(data.length < 126);
    return Buffer.concat([Buffer.from([(final ? 128 : 0) | opcode, data.length]), data]);
  };
  const assertLimit = (err, message) => {
    assert.ok(err instanceof RangeError, "Receiver must reject the bounded over-limit fixture");
    assert.equal(err.code, "WS_ERR_TOO_MANY_BUFFERED_PARTS");
    assert.equal(err.message, message);
  };
  const bounded = (promise, label) => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("Timed out: " + label)), 2000); }),
    ]).finally(() => clearTimeout(timer));
  };
  const send = (socket, value, final, compressed) =>
    new Promise((res, rej) => socket.send(value, { fin: final, compress: compressed }, (e) => (e ? rej(e) : res())));

  async function receive(Receiver, major, chunks, maxFragments, maxBufferedChunks) {
    const r = major === 7
      ? new Receiver("nodebuffer", {}, false, 32, maxBufferedChunks, maxFragments)
      : new Receiver({ binaryType: "nodebuffer", extensions: {}, isServer: false, maxPayload: 32, maxFragments, maxBufferedChunks, allowSynchronousEvents: true });
    const messages = [];
    const errors = [];
    r.on("message", (data, binary) => messages.push({ data: Buffer.from(data), binary, rawBuffer: Buffer.isBuffer(data) }));
    r.on("error", (e) => errors.push(e));
    let failure;
    try {
      for (const chunk of chunks) {
        const e = await new Promise((res) => r.write(chunk, (v) => res(v)));
        if (e) { failure = e; break; }
      }
      await new Promise((res) => setImmediate(res));
      return { messages, error: failure || errors[0] };
    } finally { r.destroy(); }
  }

  async function transport(t, WebSocket, receivingSide, compressed) {
    const server = http.createServer((_, res) => { res.writeHead(404); res.end(); });
    const sockets = new Set();
    const wss = new WebSocket.Server({
      noServer: true,
      maxFragments: receivingSide === "server" ? 2 : 0,
      maxBufferedChunks: receivingSide === "server" ? 16 : 0,
      perMessageDeflate: compressed ? { threshold: 0 } : false,
    });
    let client;
    server.on("upgrade", (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) => wss.emit("connection", ws, req)));
    wss.on("connection", (s) => { sockets.add(s); s.on("error", () => {}); });
    t.after(async () => {
      client?.terminate();
      for (const s of sockets) s.terminate();
      await new Promise((r) => wss.close(r));
      if (server.listening) await new Promise((r) => server.close(r));
    });
    await new Promise((res, rej) => { server.once("error", rej); server.listen(0, "127.0.0.1", res); });
    const accepted = once(wss, "connection");
    client = new WebSocket("ws://127.0.0.1:" + server.address().port, {
      maxFragments: receivingSide === "client" ? 2 : 0,
      maxBufferedChunks: receivingSide === "client" ? 16 : 0,
      perMessageDeflate: compressed ? { threshold: 0 } : false,
    });
    client.on("error", () => {});
    await bounded(once(client, "open"), "local connection");
    const [serverSocket] = await bounded(accepted, "local upgrade");
    const receiver = receivingSide === "server" ? serverSocket : client;
    const sender = receivingSide === "server" ? client : serverSocket;
    assert.equal(receiver.extensions.includes("permessage-deflate"), compressed);
    assert.equal(receiver._receiver._maxBufferedChunks, 16, "Public options must reach Receiver");
    let decompressions = 0;
    if (compressed) {
      const ext = receiver._extensions["permessage-deflate"];
      const orig = ext.decompress;
      ext.decompress = function (...args) { decompressions += 1; return orig.apply(this, args); };
      t.after(() => { ext.decompress = orig; });
    }
    const messages = [];
    let phase = "valid", validRes, validRej, outRes;
    const valid = bounded(new Promise((res, rej) => { validRes = res; validRej = rej; }), "valid messages");
    const outcome = new Promise((res) => { outRes = res; });
    receiver.on("message", (d) => {
      messages.push(d.toString());
      if (phase === "valid" && messages.length === 2) validRes();
      if (phase === "invalid") outRes({ kind: "message" });
    });
    receiver.on("error", (e) => { if (phase === "valid") validRej(e); else outRes({ kind: "error", error: e }); });
    for (const [val, fin] of [["a", false], ["b", true], ["c", false], ["d", true]]) await send(sender, val, fin, compressed);
    await valid;
    assert.deepEqual(messages, ["ab", "cd"]);
    assert.equal(decompressions, compressed ? 4 : 0);
    phase = "invalid";
    const closed = once(sender, "close");
    await send(sender, "", false, compressed);
    await send(sender, "", false, compressed);
    await send(sender, "", true, compressed);
    const result = await bounded(outcome, "fragment rejection");
    assert.equal(result.kind, "error");
    assertLimit(result.error, "Too many message fragments");
    const [code] = await bounded(closed, "policy close");
    assert.equal(code, 1008);
    assert.deepEqual(messages, ["ab", "cd"]);
  }

  for (const [name, metadata] of copies) {
    const dir = path.join(root, name);
    const WebSocket = require(dir);
    const Receiver = require(path.join(dir, "lib/receiver.js"));
    const major = Number(metadata.version.split(".")[0]);
    test(`${name}: version, default limits, receiver fragment/chunk bounds and disabled-limit Unicode/binary`, async () => {
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version, metadata.version);
      assert.equal(metadata.version, versions[name]);
      const wss = new WebSocket.Server({ noServer: true });
      try {
        assert.equal(wss.options.maxFragments, 16384);
        assert.equal(wss.options.maxBufferedChunks, 262144);
      } finally { wss.close(); }

      const empty = await receive(Receiver, major, [frame(1, false), frame(0, false), frame(0, true)], 2, 0);
      assertLimit(empty.error, "Too many message fragments");
      assert.equal(empty.messages.length, 0);

      const third = await receive(Receiver, major, [frame(1, false, "a"), frame(0, false, "b"), frame(0, true, "c")], 2, 0);
      assertLimit(third.error, "Too many message fragments");
      assert.equal(third.messages.length, 0);

      const reset = await receive(Receiver, major, [frame(1, false, "a"), frame(0, true, "b"), frame(1, false, "c"), frame(0, true, "d")], 2, 0);
      assert.equal(reset.error, undefined);
      assert.deepEqual(reset.messages.map((m) => m.data.toString()), ["ab", "cd"]);

      const buffered = await receive(Receiver, major, [Buffer.from([0x82, 0x7f, 0]), Buffer.from([0]), Buffer.from([0])], 0, 2);
      assertLimit(buffered.error, "Too many buffered chunks");
      assert.equal(buffered.messages.length, 0);

      const okHeader = await receive(Receiver, major, [Buffer.from([0x82, 0x7f, 0]), Buffer.from([0])], 0, 2);
      assert.equal(okHeader.error, undefined);
      assert.equal(okHeader.messages.length, 0);

      const binary = Buffer.from([0, 1, 254]);
      const unicode = await receive(Receiver, major, [frame(1, false), frame(0, false), frame(0, true), frame(1, true, "حافظ"), frame(2, true, binary)], 0, 0);
      assert.equal(unicode.error, undefined);
      assert.deepEqual(unicode.messages.map((m) => m.data), [Buffer.alloc(0), Buffer.from("حافظ"), binary]);
      assert.deepEqual(unicode.messages.map((m) => m.binary), major === 7 ? [undefined, undefined, undefined] : [false, false, true]);
      assert.deepEqual(unicode.messages.map((m) => m.rawBuffer), major === 7 ? [false, false, true] : [true, true, true]);
    });
    describe(`${name} transport`, { concurrency: true }, () => {
      for (const side of ["server", "client"]) {
        for (const compressed of [false, true]) {
          test(`${name} public ${side} limit and close code, compressed=${compressed}`, { timeout: 6000 }, (t) =>
            transport(t, WebSocket, side, compressed));
        }
      }
    });
  }
  test("declared dependency owners resolve their reviewed external WS instances", () => {
    const owners = {
      "node_modules/react-native": "node_modules/ws",
      "node_modules/@react-native/dev-middleware": "node_modules/ws",
      "node_modules/metro": "node_modules/ws",
      "node_modules/react-devtools-core": "node_modules/ws",
      "node_modules/@supabase/realtime-js": "node_modules/@supabase/realtime-js/node_modules/ws",
      "node_modules/jsdom": "node_modules/jsdom/node_modules/ws",
      "node_modules/expo/node_modules/@expo/cli": "node_modules/expo/node_modules/ws",
    };
    for (const [ownerPath, wsPath] of Object.entries(owners)) {
      const owner = createRequire(path.join(root, ownerPath, "package.json"));
      assert.equal(owner.resolve("ws"), require.resolve(path.join(root, wsPath)));
      assert.equal(owner("ws/package.json").version, versions[wsPath]);
    }
  });
}

// --- source-map-js & bundled tailwindcss source-map ---
{
  const leaf = () => ({ version: 3, sources: ["fixture.js"], sourcesContent: ["x"], names: [], mappings: "AAAA" });
  const empty = () => ({ ...leaf(), mappings: "" });
  const section = (line, column, map = leaf()) => ({ offset: { line, column }, map });
  const indexed = (...sections) => ({ version: 3, sections });
  const at = (line, column, map = leaf()) => indexed(section(line, column, map));
  const invalidOffsets = [
    ["string", "1"], ["null", null], ["undefined", undefined], ["object", {}], ["array", []],
    ["boolean", true], ["negative", -1], ["fraction", 1.5], ["NaN", NaN],
    ["infinity", Infinity], ["unsafe integer", Number.MAX_SAFE_INTEGER + 1],
  ];

  function assertQuickSortBehavior(sort) {
    const asc = (a, b) => a - b;
    for (const values of [[3, 1, 2], [2, 1, 2, 1]]) {
      const expected = [...values].sort(asc);
      sort(values, asc);
      assert.deepEqual(values, expected);
    }
    const desc = [1, 3, 2];
    sort(desc, (a, b) => b - a);
    assert.deepEqual(desc, [3, 2, 1]);
    const prefix = [99, 3, 1, 2];
    sort(prefix, asc, 1);
    assert.deepEqual(prefix, [99, 1, 2, 3]);
  }

  function registerSourceMapCases(label, { SourceMapConsumer, SourceMapGenerator, SourceNode }) {
    const consume = (map) => new SourceMapConsumer(map);
    test(`${label}: offset validation, caps, nesting, ordering, SourceNode and generator round-trip`, () => {
      for (const field of ["line", "column"]) {
        for (const [, val] of invalidOffsets) {
          const map = at(0, 0);
          map.sections[0].offset[field] = val;
          assert.ok(Object.hasOwn(map.sections[0].offset, field));
          assert.throws(() => consume(map), /Section offset line and column must be non-negative integers/);
        }
        const missing = at(0, 0);
        delete missing.sections[0].offset[field];
        assert.throws(() => consume(missing), /required argument/);
      }
      assert.throws(() => consume(at(0, -Infinity)), /non-negative integers/);
      assert.throws(() => consume(at(-Infinity, 0)));
      assert.throws(() => consume(at(10000001, 0)), /must not exceed 10000000/);
      for (const map of [at(10000000, 0), at(0, 0), at(-0, -0), at(0, Number.MAX_SAFE_INTEGER)]) {
        assert.doesNotThrow(() => consume(map));
      }
      assert.throws(() => consume(at(Number.MAX_SAFE_INTEGER, 0)), /must not exceed 10000000/);
      assert.doesNotThrow(() => consume(at(5000000, 0, at(5000000, 0))));
      assert.throws(() => consume(at(5000001, 0, at(5000000, 0))), /including offsets of nested sections/);
      const siblings = indexed(section(0, 0, at(10000000, 0, empty())), section(1, 0, empty()));
      assert.doesNotThrow(() => consume(at(0, 0, siblings)));
      assert.throws(() => consume(at(1, 0, siblings)), /including offsets of nested sections/);
      assert.throws(() => consume(indexed(section(0, 0), section(1.5, 0))), /non-negative integers/);
      assert.throws(() => consume(indexed(section(0, 0), section(1, "1"))), /non-negative integers/);
      assert.throws(() => consume(at(0, 0, at(0, "1"))), /non-negative integers/);
      assert.throws(() => consume(indexed(section(1, 0), section(0, 0))), /ordered and non-overlapping/);
      assert.throws(() => consume(indexed(section(0, 1), section(0, 0))), /ordered and non-overlapping/);
      assert.throws(() => consume({ version: 4, sections: [] }), /Unsupported version/);
      assert.throws(() => consume(indexed({ offset: { line: 0, column: 0 }, url: "unused.map" })), /not implemented/);

      let nested = leaf();
      for (let i = 0; i < 5; i++) nested = at(1000, 0, nested);
      const mappings = [];
      consume(nested).eachMapping((m) => mappings.push(m));
      assert.equal(mappings.length, 1);
      assert.equal(mappings[0].generatedLine, 5001);
      assert.equal(mappings[0].generatedColumn, 0);
      assert.equal(mappings[0].source, "fixture.js");

      const c3 = consume(at(0, 0, at(0, 0, at(0, 0))));
      const inner = c3._sections[0].consumer._sections[0].consumer._sections[0].consumer;
      const srcs = inner.sources;
      let srcReads = 0;
      Object.defineProperty(inner, "sources", { configurable: true, get() { srcReads++; return srcs; } });
      try { assert.deepEqual(c3.sources, ["fixture.js"]); assert.equal(srcReads, 1); } finally { delete inner.sources; }

      assert.equal(SourceNode.fromStringWithSourceMap("x", consume(at(8, 0))).toString(), "x");
      assert.equal(SourceNode.fromStringWithSourceMap("a\nb\n", consume({ ...leaf(), mappings: "AAAA;AACA", sourcesContent: ["a\nb\n"] })).toString(), "a\nb\n");

      const gGap = new SourceMapGenerator();
      gGap.addMapping({ generated: { line: 9, column: 0 }, original: { line: 1, column: 0 }, source: "fixture.js" });
      const m0 = gGap._mappings.toArray()[0];
      const origDesc = Object.getOwnPropertyDescriptor(m0, "generatedLine");
      let lineReads = 0;
      Object.defineProperty(m0, "generatedLine", { configurable: true, get() { lineReads++; return origDesc.value; } });
      let encodedGap;
      try {
        encodedGap = gGap.toString();
        assert.ok(lineReads > 0 && lineReads <= 4, "Expected constant mapping reads, observed " + lineReads);
      } finally { Object.defineProperty(m0, "generatedLine", origDesc); }
      assert.deepEqual(Object.getOwnPropertyDescriptor(m0, "generatedLine"), origDesc);
      assert.equal(JSON.parse(encodedGap).mappings, ";;;;;;;;AAAA");
      assert.deepEqual(consume(encodedGap).originalPositionFor({ line: 9, column: 0 }), { source: "fixture.js", line: 1, column: 0, name: null });

      const src = "حافظ.js", name = "حافظ", content = "a\nb\nc\nd";
      const g = new SourceMapGenerator({ file: "out.js" });
      for (const [line, column, originalLine, originalColumn, lbl] of [
        [4, 3, 3, 1, name], [1, 0, 1, 0, null], [4, 0, 2, 0, null], [5, 0, 4, 0, null],
      ]) g.addMapping({ generated: { line, column }, original: { line: originalLine, column: originalColumn }, source: src, name: lbl });
      g.setSourceContent(src, content);
      const encoded = g.toString();
      assert.ok(encoded.length < 500);
      const consumer = consume(encoded);
      const positions = [];
      consumer.eachMapping((m) => positions.push([m.generatedLine, m.generatedColumn, m.originalLine, m.originalColumn, m.name]));
      assert.deepEqual(positions, [[1, 0, 1, 0, null], [4, 0, 2, 0, null], [4, 3, 3, 1, name], [5, 0, 4, 0, null]]);
      assert.deepEqual(consumer.originalPositionFor({ line: 4, column: 3 }), { source: src, line: 3, column: 1, name });
      const gen = consumer.generatedPositionFor({ source: src, line: 3, column: 1 });
      assert.equal(gen.line, 4);
      assert.equal(gen.column, 3);
      assert.equal(consumer.sourceContentFor(src), content);
    });
  }

  // External source-map-js + PostCSS
  const depsPath = require.resolve("tailwindcss/lib/cli/build/deps.js");
  const tailwind = createRequire(depsPath);
  const postcss = require(depsPath).loadPostcss();
  const owner = createRequire(tailwind.resolve("postcss/package.json"));
  const parse = (prev) => postcss.parse("a{}", { from: "/synthetic/input.css", map: { prev } });
  const external = owner("source-map-js");

  registerSourceMapCases("external source-map", external);
  test("external source-map-js: PostCSS lock/resolution, invalid/valid prev maps and VM quicksort", () => {
    assert.equal(postcss, tailwind("postcss"));
    const copies = Object.entries(lock.packages).filter(([n]) => n.endsWith("/source-map-js"));
    assert.deepEqual(copies.map(([n]) => n), ["node_modules/source-map-js"]);
    assert.equal(owner.resolve("source-map-js"), require.resolve(path.join(root, "node_modules/source-map-js")));
    assert.equal(owner("source-map-js/package.json").version, "1.2.4");
    assert.equal(copies[0][1].version, "1.2.4");

    for (const form of ["object", "JSON"]) {
      const prev = (m) => (form === "JSON" ? JSON.stringify(m) : m);
      for (const map of [at(10000001, 0), at(5000001, 0, at(5000000, 0)), at(-1, 0), at(0, 1.5), at("1", 0), at(0, null)]) {
        assert.throws(() => parse(prev(map)), /Section offset/);
      }
      const res = parse(prev(at(0, 0)));
      assert.equal(res.toString(), "a{}");
      const origin = res.source.input.origin(1, 1);
      assert.equal(origin.line, 1);
      assert.equal(origin.column, 1);
      assert.equal(origin.source, "x");
    }
    assert.throws(() => parse(JSON.stringify(at(0, 0)).replace('"line":0', '"line":1e999')), /non-negative integers/);

    const entry = owner.resolve("source-map-js/lib/quick-sort.js");
    const entrySrc = fs.readFileSync(entry, "utf8");
    for (const allowed of [false, true]) {
      const output = {};
      const ctx = vm.createContext({ exports: output }, { codeGeneration: { strings: allowed, wasm: false } });
      if (allowed) assert.equal(vm.runInContext("new Function('return 7')()", ctx, { timeout: 1000 }), 7);
      else assert.throws(() => vm.runInContext("new Function('return 7')()", ctx, { timeout: 1000 }), { name: "EvalError" });
      vm.runInContext(entrySrc, ctx, { filename: entry, timeout: 1000 });
      assertQuickSortBehavior(output.quickSort);
    }
  });

  // Bundled tailwindcss peers/index.js source-map
  const peersFile = require.resolve("tailwindcss/peers/index.js");
  const peersSrc = fs.readFileSync(peersFile, "utf8");
  const exposure = `
module.exports.__sourceMapProof = {
  library: require_source_map(), consumer: require_source_map_consumer,
  generator: require_source_map_generator, node: require_source_node,
  sort: require_quick_sort, cssTrees: [require_sourceMap, require_sourceMap2]
};`;
  const loaded = new Module(peersFile, module);
  loaded.filename = peersFile;
  loaded.paths = Module._nodeModulePaths(path.dirname(peersFile));
  loaded._compile(peersSrc + exposure, peersFile);
  const proof = loaded.exports.__sourceMapProof;
  const library = proof.library;

  registerSourceMapCases("bundled source-map", library);
  test("bundled Tailwind source-map: isolation, lazyPostcss, css-tree, VM sorter and cssnano", async () => {
    for (const n of ["SourceMapConsumer", "SourceMapGenerator", "SourceNode"]) assert.notEqual(library[n], external[n]);
    assert.equal(proof.consumer(), proof.consumer());
    assert.equal(proof.generator(), proof.generator());
    assert.equal(proof.node(), proof.node());
    assert.equal(proof.sort(), proof.sort());
    assert.equal(library.SourceMapConsumer, proof.consumer().SourceMapConsumer);
    assert.equal(library.SourceMapGenerator, proof.generator().SourceMapGenerator);
    assert.equal(library.SourceNode, proof.node().SourceNode);
    const gen = new library.SourceMapGenerator();
    gen.addMapping({ generated: { line: 1, column: 0 }, original: { line: 1, column: 0 }, source: "fixture.js" });
    gen.setSourceContent("fixture.js", "حافظ");
    const c = new library.SourceMapConsumer(gen.toString());
    assert.ok(c instanceof library.SourceMapConsumer);
    assert.equal(library.SourceNode.fromStringWithSourceMap("حافظ", c).toString(), "حافظ");

    const bundledPostcss = require(peersFile).lazyPostcss();
    const parseB = (prev) => bundledPostcss.parse("a{}", { from: "/synthetic/input.css", map: { prev } });
    for (const m of [at(10000001, 0), at(5000001, 0, at(5000000, 0)), at("1", 0), at(0, -1)]) {
      for (const prev of [m, JSON.stringify(m)]) assert.throws(() => parseB(prev), /Section offset/);
    }
    for (const prev of [at(0, 0), JSON.stringify(at(0, 0))]) {
      const res = parseB(prev);
      assert.equal(res.toString(), "a{}");
      const origin = res.source.input.origin(1, 1);
      assert.equal(origin.line, 1);
      assert.equal(origin.column, 0);
      assert.equal(origin.source, "x");
    }

    for (const factory of proof.cssTrees) {
      let css = "";
      const h = factory().generateSourceMap({ node(n) { this.emit(n.value); }, emit(v) { css += v; }, result() { return css; } });
      h.node({ type: "Declaration", value: "color:red", loc: { source: "fixture.css", start: { line: 1, column: 1 } } });
      h.emit("\n");
      h.node({ type: "Declaration", value: "حافظ:x", loc: { source: "fixture.css", start: { line: 3, column: 2 } } });
      const res = h.result();
      assert.equal(res.css, "color:red\nحافظ:x");
      assert.ok(res.map instanceof library.SourceMapGenerator);
      assert.notEqual(res.map.constructor, external.SourceMapGenerator);
      res.map.setSourceContent("fixture.css", "color:red\n\n حافظ:x");
      const ct = new library.SourceMapConsumer(res.map.toString());
      assert.deepEqual(ct.originalPositionFor({ line: 2, column: 0 }), { source: "fixture.css", line: 3, column: 1, name: null });
      assert.equal(ct.sourceContentFor("fixture.css"), "color:red\n\n حافظ:x");
    }

    const hostRequire = createRequire(peersFile);
    for (const allowed of [false, true]) {
      const common = { exports: {} };
      const required = [];
      const ctx = vm.createContext(
        {
          module: common, exports: common.exports, process, Buffer, console,
          __filename: peersFile, __dirname: path.dirname(peersFile),
          require(n) { assert.ok(Module.isBuiltin(n), "Bundled parser must not delegate: " + n); required.push(n); return hostRequire(n); },
        },
        { codeGeneration: { strings: allowed, wasm: false } },
      );
      if (allowed) assert.equal(vm.runInContext("new Function('return 7')()", ctx, { timeout: 1000 }), 7);
      else assert.throws(() => vm.runInContext("new Function('return 7')()", ctx, { timeout: 1000 }), { name: "EvalError" });
      vm.runInContext(peersSrc + exposure, ctx, { filename: peersFile, timeout: 2000 });
      assertQuickSortBehavior(common.exports.__sourceMapProof.sort().quickSort);
      assert.ok(required.every(Module.isBuiltin));
    }

    const peers = require(peersFile);
    const min = await peers.lazyPostcss()([peers.lazyCssnano()()]).process("a { color: #ff0000; margin: 0px 0px; }", {
      from: "/synthetic/input.css", map: { inline: false },
    });
    assert.equal(min.css.replace(/\n\/\*# sourceMappingURL=.*?\*\//, ""), "a{color:red;margin:0}");
    const pos = new library.SourceMapConsumer(min.map.toString()).originalPositionFor({ line: 1, column: 0 });
    assert.equal(pos.line, 1);
    assert.equal(pos.column, 0);
  });
}

// --- expo-router query-string ---
test("Expo Router reads encoded Arabic and English links with the installed query parser", () => {
  const query = createRequire(require.resolve("expo-router/package.json"))("query-string");
  const params = { q: "الرحمن", reference: "2:255", label: "Page 50" };
  assert.deepEqual({ ...query.parse(query.stringify(params)) }, params);
  assert.equal(query.parse("q=verse+%26+word").q, "verse & word");
});
