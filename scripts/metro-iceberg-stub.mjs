// Bundled by Metro in place of iceberg-js when imported by @supabase/storage-js (metro.config.js).
// Hafiz never uses Supabase Storage Analytics / Apache Iceberg tables.
export class IcebergRestCatalog {
  constructor() {
    throw new Error("Supabase Iceberg analytics catalog is not enabled in Hafiz");
  }
}
