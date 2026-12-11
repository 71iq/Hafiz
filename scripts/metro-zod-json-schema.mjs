// Bundled by Metro in place of zod/v4/core/to-json-schema.js (metro.config.js). Hafiz never
// generates JSON Schema from Zod schemas; this keeps classic/schemas.js's lazy `~standard` getter
// valid without shipping 9.4 KB of JSON Schema serialization logic.
function unsupported() {
  throw new Error("zod JSON Schema generation is not bundled in Hafiz");
}

export function createStandardJSONSchemaMethod() {
  return unsupported;
}

export function createToJSONSchemaMethod() {
  return unsupported;
}

export function initializeContext() {
  unsupported();
}

export function processSchema() {
  unsupported();
}

export function extractDefs() {
  unsupported();
}

export function finalize() {
  unsupported();
}

export function handleUnrepresentable() {
  unsupported();
}
