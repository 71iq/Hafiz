import { ABOUT_PAGE_CONTENT } from "@/lib/public-pages/pages/about";
import { CREDITS_PAGE_CONTENT } from "@/lib/public-pages/pages/credits";
import { PRIVACY_PAGE_CONTENT } from "@/lib/public-pages/pages/privacy";
import { TERMS_PAGE_CONTENT } from "@/lib/public-pages/pages/terms";
import type { PublicPageContent, PublicPageKey, PublicPageLanguage } from "@/lib/public-pages/types";

export {
  PUBLIC_PAGE_LABELS,
  TABLE_OF_CONTENTS_MIN_SECTIONS,
  type PublicPageContent,
  type PublicPageKey,
  type PublicPageLanguage,
} from "@/lib/public-pages/types";

export const PUBLIC_PAGE_CONTENT: Record<PublicPageKey, Record<PublicPageLanguage, PublicPageContent>> = {
  about: ABOUT_PAGE_CONTENT,
  privacy: PRIVACY_PAGE_CONTENT,
  terms: TERMS_PAGE_CONTENT,
  credits: CREDITS_PAGE_CONTENT,
};
