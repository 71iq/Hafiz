// Bundled by Metro in place of zod v4's unreferenced `compile`, `fromJSONSchema`, and
// `JSONSchemaGenerator` re-exports (metro.config.js). Hafiz never calls these APIs, and Metro
// cannot tree-shake `export *` / named re-exports out of zod's barrel files.
export const INVALID = Symbol.for("zod.compile.invalid");

export class ZodCompileAsyncError extends Error {
  constructor(message = "z.compile is unavailable in this bundle") {
    super(message);
    this.name = "ZodCompileAsyncError";
  }
}

export class ZodCompileUnsupportedError extends Error {
  constructor(feature = "unknown") {
    super(`z.compile is unavailable in this bundle (${feature})`);
    this.name = "ZodCompileUnsupportedError";
  }
}

function unsupported(name) {
  throw new Error(`zod.${name} is not bundled in Hafiz`);
}

export function compile() {
  unsupported("compile");
}

export function withParser() {
  unsupported("withParser");
}

export function compileFn() {
  unsupported("compileFn");
}

export function fromJSONSchema() {
  unsupported("fromJSONSchema");
}

export class JSONSchemaGenerator {
  constructor() {
    unsupported("JSONSchemaGenerator");
  }
}
