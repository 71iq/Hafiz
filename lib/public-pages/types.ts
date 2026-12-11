export type PublicPageLanguage = "en" | "ar";
export type PublicPageKey = "about" | "privacy" | "terms" | "credits";

export type PublicPageLink = {
  label: string;
  href: string;
  external?: boolean;
};

type PublicPageSection = {
  /** Anchor for the table of contents. */
  id: string;
  title: string;
  body?: string[];
  bullets?: string[];
  links?: PublicPageLink[];
};

export type PublicPageContent = {
  /** Label in the page switcher. */
  tabLabel: string;
  /** Small line above the title, only where it adds to the title. */
  eyebrow?: string;
  title: string;
  description: string;
  lastUpdated?: string;
  sections: PublicPageSection[];
};

export { PUBLIC_PAGE_FROM_SETTINGS } from "@/lib/public-pages/routes";

/** Pages with at least this many sections open with a table of contents. */
export const TABLE_OF_CONTENTS_MIN_SECTIONS = 4;

export const PUBLIC_PAGE_TAB_LABELS: Record<PublicPageKey, Record<PublicPageLanguage, string>> = {
  about: { en: "About Hafiz", ar: "عن حافظ" },
  privacy: { en: "Privacy Policy", ar: "سياسة الخصوصية" },
  terms: { en: "Terms of Service", ar: "شروط الخدمة" },
  credits: { en: "Credits", ar: "المصادر والاعتمادات" },
};

export const PUBLIC_PAGE_LABELS: Record<
  PublicPageLanguage,
  {
    home: string;
    language: string;
    changeLanguage: string;
    back: string;
    backToHafiz: string;
    external: string;
    linkFailed: string;
    contents: string;
    emailFailed: string;
    copyEmail: string;
    copied: string;
    copyFailed: string;
  }
> = {
  en: {
    home: "Open Hafiz",
    language: "العربية",
    changeLanguage: "Change language",
    back: "Back",
    backToHafiz: "Back to Hafiz",
    external: "External link",
    linkFailed: "Could not open link",
    contents: "On this page",
    emailFailed: "Could not open your email app. You can copy the address instead:",
    copyEmail: "Copy",
    copied: "Copied",
    copyFailed: "Could not copy",
  },
  ar: {
    home: "افتح حافظ",
    language: "English",
    changeLanguage: "تغيير اللغة",
    back: "رجوع",
    backToHafiz: "العودة إلى حافظ",
    external: "رابط خارجي",
    linkFailed: "تعذر فتح الرابط",
    contents: "في هذه الصفحة",
    emailFailed: "تعذر فتح تطبيق البريد. يمكنك نسخ العنوان بدلًا من ذلك:",
    copyEmail: "نسخ",
    copied: "تم النسخ",
    copyFailed: "تعذر النسخ",
  },
};
