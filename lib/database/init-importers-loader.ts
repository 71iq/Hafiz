import * as importers from "./init-importers";

export type InitImportersModule = typeof importers;

export async function loadInitImporters(): Promise<InitImportersModule> {
  return importers;
}
