export type SyncEngineModule = typeof import("@/lib/database/sync");
export type QfUserSyncModule = typeof import("@/lib/quran-foundation/user-sync");

let loadedSync: SyncEngineModule | null = null;
let loadedQfSync: QfUserSyncModule | null = null;

export async function loadSyncEngine(): Promise<SyncEngineModule> {
  if (!loadedSync) {
    loadedSync = await import("@/lib/database/sync");
  }
  return loadedSync;
}

export function clearRestoreConsentRequestsIfLoaded(): void {
  loadedSync?.clearRestoreConsentRequests();
}

export async function loadQfUserSync(): Promise<QfUserSyncModule> {
  if (!loadedQfSync) {
    loadedQfSync = await import("@/lib/quran-foundation/user-sync");
  }
  return loadedQfSync;
}

export function runFullQfUserSync(...args: Parameters<QfUserSyncModule["fullQfUserSync"]>) {
  return loadQfUserSync().then((mod) => mod.fullQfUserSync(...args));
}

export function runInitialQfUserSyncCall(...args: Parameters<QfUserSyncModule["runInitialQfUserSync"]>) {
  return loadQfUserSync().then((mod) => mod.runInitialQfUserSync(...args));
}
