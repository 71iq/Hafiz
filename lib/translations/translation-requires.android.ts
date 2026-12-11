import { readAndroidDataset } from "@/modules/hafiz-reader-content";
import { translationRequires } from "./translation-membership";
export { translationRequires };

export async function loadTranslation(langCode: string): Promise<Array<{ surah: number; ayah: number; text: string }>> {
  if (translationRequires[langCode] !== true) throw new Error("Unknown translation: " + langCode);
  return (await readAndroidDataset(`translations/${langCode}.json`)) as Array<{
    surah: number;
    ayah: number;
    text: string;
  }>;
}
