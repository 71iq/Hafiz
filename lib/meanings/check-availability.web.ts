import type { MeaningLanguage } from "@/lib/meanings/lemma-index";

// The compiled meanings check bank ships items for both English and Arabic (verified in
// tests/unit/meanings-core.test.ts), so web skips importing the 12 KB bank until the user starts a check.
export function hasMeaningsCheckFor(_language: MeaningLanguage): boolean {
  return true;
}
