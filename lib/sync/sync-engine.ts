import * as syncMod from "@/lib/database/sync";
import * as qfSyncMod from "@/lib/quran-foundation/user-sync";

export type SyncEngineModule = typeof syncMod;
export type QfUserSyncModule = typeof qfSyncMod;

export async function loadSyncEngine(): Promise<SyncEngineModule> {
  return syncMod;
}

export function clearRestoreConsentRequestsIfLoaded(): void {
  syncMod.clearRestoreConsentRequests();
}

export async function loadQfUserSync(): Promise<QfUserSyncModule> {
  return qfSyncMod;
}

export function runFullQfUserSync(...args: Parameters<QfUserSyncModule["fullQfUserSync"]>) {
  return qfSyncMod.fullQfUserSync(...args);
}

export function runInitialQfUserSyncCall(...args: Parameters<QfUserSyncModule["runInitialQfUserSync"]>) {
  return qfSyncMod.runInitialQfUserSync(...args);
}
