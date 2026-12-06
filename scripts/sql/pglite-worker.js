// PGlite in a worker thread, for jest (engagement GR1-04). PGlite loads part of itself with a
// dynamic import, which jest's module sandbox refuses without --experimental-vm-modules, so jest
// talks to a worker running plain node instead. The client answers the same calls the shim uses on
// a PGlite directly: query, exec and roleQuery, plus migrate and close. Test-only.
"use strict";

const path = require("node:path");
const { Worker, isMainThread, parentPort } = require("node:worker_threads");

if (!isMainThread && parentPort) {
  const { createSupabaseBase, migrate, roleQuery } = require("./pglite-supabase.js");
  let db = null;
  const ops = {
    async start() {
      db = await createSupabaseBase();
      return null;
    },
    migrate: (options) => migrate(db, { ...options, step: undefined }).then(() => null),
    query: (sql, params) => db.query(sql, params),
    exec: (sql) => db.exec(sql),
    roleQuery: (claims, sql, params) => roleQuery(db, claims, sql, params),
    async close() {
      await db.close();
      return null;
    },
  };
  parentPort.on("message", async ({ id, op, args }) => {
    try {
      const value = await ops[op](...args);
      parentPort.postMessage({
        id,
        value: value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value,
      });
    } catch (error) {
      parentPort.postMessage({
        id,
        error: { message: error.message, code: error.code, detail: error.detail, hint: error.hint },
      });
    }
  });
}

/** Starts the worker and returns a client with the PGlite calls the shim and tests need. */
async function startPGliteWorker() {
  const worker = new Worker(path.join(__dirname, "pglite-worker.js"));
  const waiting = new Map();
  let next = 0;
  worker.on("message", ({ id, value, error }) => {
    const pending = waiting.get(id);
    waiting.delete(id);
    if (!pending) return;
    if (error) pending.reject(Object.assign(new Error(error.message), error));
    else pending.resolve(value);
  });
  worker.on("error", (error) => {
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  });
  const call = (op, ...args) =>
    new Promise((resolve, reject) => {
      const id = (next += 1);
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  await call("start");
  return {
    migrate: (options = {}) => call("migrate", options),
    query: (sql, params = []) => call("query", sql, params),
    exec: (sql) => call("exec", sql),
    roleQuery: (claims, sql, params = []) => call("roleQuery", claims, sql, params),
    async close() {
      await call("close");
      await worker.terminate();
    },
  };
}

module.exports = { startPGliteWorker };
