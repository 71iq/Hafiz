import { CHECK_BANK } from "@/lib/meanings/check-bank";
import type { MeaningLanguage } from "@/lib/meanings/lemma-index";
import { hasCheckItems } from "@/lib/meanings/level-check";

export function hasMeaningsCheckFor(language: MeaningLanguage): boolean {
  return hasCheckItems(CHECK_BANK, language);
}
