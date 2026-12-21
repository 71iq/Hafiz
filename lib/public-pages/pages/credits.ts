import type { PublicPageContent, PublicPageLanguage, PublicPageLink } from "@/lib/public-pages/types";

const CREDIT_LINES_EN = [
  "Word meanings: quran-words.com",
  "I'rab: al-Da'as via qul.tarteel.ai",
  "Qira'at: Qur'anic Encyclopedia via qul.tarteel.ai",
  "Reasons of revelation: mostafaahmed97/asbab-al-nuzul-dataset (MIT)",
  "Tafsir al-Tahrir wa al-Tanwir: QUL / Tarteel AI",
  "Tafsir Al Qurtubi: QUL / Tarteel AI",
  "Al-Kashshaf Al-Zamakhshari: QUL / Tarteel AI",
  "Tafsir Al-Alusi: QUL / Tarteel AI",
  "Nazam Al-Durar Al-Biqa'i: QUL / Tarteel AI",
  "Tafsir Al-Razi: QUL / Tarteel AI",
  "Al-Bahr Al-Madid: Quranpedia book 206",
  "Tafsir Jalalayn: QUL / Tarteel AI",
  "Tafsir Al Jalalayn - English: QUL / Tarteel AI",
  "Bridges translation: Fadel Soliman via QUL / Tarteel AI",
  "Mutashabihat and similar ayah tails: NourQuran.com.",
  "Surah information in Arabic: Quranpedia",
  "Surah information in English: Sayyid Abul Ala Maududi - Tafhim al-Qur'an - The Meaning of the Quran",
  "Tajweed markings: cpfair/quran-tajweed (CC BY 4.0)",
  "Tajweed descriptions: adapted from educational sources",
];

const CREDIT_LINES_AR = [
  "معاني كلمات القرآن (quran-words.com)",
  "إعراب القرآن - الدعاس (qul.tarteel.ai)",
  "الموسوعة القرآنية في القراءات (qul.tarteel.ai)",
  "أسباب النزول: mostafaahmed97/asbab-al-nuzul-dataset (MIT)",
  "تفسير التحرير والتنوير: QUL / Tarteel AI",
  "تفسير القرطبي: QUL / Tarteel AI",
  "الكشاف للزمخشري: QUL / Tarteel AI",
  "تفسير الألوسي: QUL / Tarteel AI",
  "نظم الدرر للبقاعي: QUL / Tarteel AI",
  "تفسير الرازي: QUL / Tarteel AI",
  "البحر المديد: Quranpedia (كتاب 206)",
  "تفسير الجلالين: QUL / Tarteel AI",
  "تفسير الجلالين بالإنجليزية: QUL / Tarteel AI",
  "ترجمة Bridges: فاضل سليمان عبر QUL / Tarteel AI",
  "المتشابهات وخواتيم الآيات: موقع نور قرآن NourQuran.com (بإذن مسبق).",
  "معلومات السور بالعربية: Quranpedia",
  "معلومات السور بالإنجليزية: سيد أبو الأعلى المودودي - تفهيم القرآن - The Meaning of the Quran",
  "علامات التجويد (cpfair/quran-tajweed، CC BY 4.0)",
  "شرح أحكام التجويد - بتصرف من مصادر تعليمية متعددة",
];

/**
 * NOTICE.md, reproduced for the Credits page. The English lines keep NOTICE.md's wording, source names
 * and license names exactly (only the Markdown code marks are dropped); the Arabic lines translate the
 * descriptions and keep every source name and license name unchanged. Update NOTICE.md first.
 */
const NOTICE_LICENSE_EN = [
  "The Hafiz source code and project documentation are licensed under the MIT License unless a file says otherwise.",
  "Bundled Quran text, fonts, translations, tafsir, tajweed, morphology, layout data, and other third-party datasets are not relicensed as MIT by this repository. Those materials remain subject to their original source terms, attribution requirements, and usage restrictions.",
];

const NOTICE_LICENSE_AR = [
  "شيفرة حافظ المصدرية ووثائق المشروع مرخّصة بموجب MIT License ما لم يذكر ملف خلاف ذلك.",
  "نص القرآن والخطوط والترجمات والتفاسير وبيانات التجويد والصرف والتخطيط وغيرها من البيانات الخارجية المرفقة لا يعاد ترخيصها بموجب MIT في هذا المستودع. وتبقى خاضعة لشروط مصادرها الأصلية ومتطلبات الإسناد وقيود الاستخدام.",
];

const NOTICE_SOURCES_EN = [
  "Quran text and metadata: bundled in assets/data/quran-data.json and related local SQLite imports.",
  "QCF2 / KFGQPC V2 fonts: bundled in assets/fonts/QPC_V2/. These fonts are free to use, copy, and distribute under their source terms, and may not be sold, modified, or reverse-engineered.",
  "Al-Muyassar tafsir: sourced from spa5k/tafsir_api, MIT License.",
  "Fi Zilal al-Quran tafsir: bundled as a Hafiz tafsir source.",
  "Sahih International English translation: bundled in assets/data/translation-sahih.json.",
  "Additional translations: bundled in assets/data/translations/.",
  "Page mapping data: sourced from rn0x/Quran-Data, MIT License.",
  "Word-by-word and Quranic resource data: bundled from Quranic resource datasets used by Hafiz.",
  "MASAQ morphology and i'rab data: CC BY 3.0.",
  "Tajweed data: sourced from cpfair/quran-tajweed, CC BY 4.0.",
  "Tajweed rule descriptions: adapted from educational tajweed references and bundled in assets/data/tajweed-rules-en.json and assets/data/tajweed-rules-ar.json.",
  "Reasons of revelation data: sourced from mostafaahmed97/asbab-al-nuzul-dataset, MIT License.",
];

const NOTICE_SOURCES_AR = [
  "نص القرآن وبياناته الوصفية: مرفقة في assets/data/quran-data.json وما يرتبط بها من بيانات SQLite محلية.",
  "خطوط QCF2 / KFGQPC V2: مرفقة في assets/fonts/QPC_V2/. يجوز استخدام هذه الخطوط ونسخها وتوزيعها مجانًا وفق شروط مصدرها، ولا يجوز بيعها أو تعديلها أو الهندسة العكسية لها.",
  "تفسير الميسر: من spa5k/tafsir_api، MIT License.",
  "تفسير في ظلال القرآن: مرفق مصدرًا للتفسير في حافظ.",
  "ترجمة Sahih International الإنجليزية: مرفقة في assets/data/translation-sahih.json.",
  "ترجمات إضافية: مرفقة في assets/data/translations/.",
  "بيانات ربط الصفحات: من rn0x/Quran-Data، MIT License.",
  "بيانات الكلمات والموارد القرآنية: مرفقة من مجموعات بيانات الموارد القرآنية التي يستخدمها حافظ.",
  "بيانات الصرف والإعراب MASAQ: CC BY 3.0.",
  "بيانات التجويد: من cpfair/quran-tajweed، CC BY 4.0.",
  "شرح أحكام التجويد: بتصرف من مراجع تعليمية للتجويد، ومرفق في assets/data/tajweed-rules-en.json وassets/data/tajweed-rules-ar.json.",
  "بيانات أسباب النزول: من mostafaahmed97/asbab-al-nuzul-dataset، MIT License.",
];

/** The named source repositories and the license texts NOTICE.md names. */
const NOTICE_SOURCE_LINKS: PublicPageLink[] = [
  { label: "spa5k/tafsir_api", href: "https://github.com/spa5k/tafsir_api", external: true },
  { label: "rn0x/Quran-Data", href: "https://github.com/rn0x/Quran-Data", external: true },
  { label: "cpfair/quran-tajweed", href: "https://github.com/cpfair/quran-tajweed", external: true },
  {
    label: "mostafaahmed97/asbab-al-nuzul-dataset",
    href: "https://github.com/mostafaahmed97/asbab-al-nuzul-dataset",
    external: true,
  },
  { label: "MIT License", href: "https://opensource.org/license/mit", external: true },
  { label: "CC BY 3.0", href: "https://creativecommons.org/licenses/by/3.0/", external: true },
  { label: "CC BY 4.0", href: "https://creativecommons.org/licenses/by/4.0/", external: true },
];

const NOTICE_ATTRIBUTION_EN = [
  "When redistributing Hafiz, keep this notice, the MIT license, and any source-specific notices required by the bundled datasets and fonts. Do not remove attribution for Quranic text, fonts, translations, tafsir, tajweed, morphology, or other third-party materials.",
  "If a source-specific license or attribution term needs to be clarified, update this file before broad redistribution.",
];

const NOTICE_ATTRIBUTION_AR = [
  "عند إعادة توزيع حافظ، احتفظ بهذا الإشعار وبترخيص MIT وبأي إشعارات خاصة بالمصادر تتطلبها البيانات والخطوط المرفقة. لا تحذف الإسناد لنص القرآن أو الخطوط أو الترجمات أو التفاسير أو التجويد أو الصرف أو غيرها من المواد الخارجية.",
  "إذا احتاج ترخيص أو شرط إسناد خاص بمصدر إلى توضيح، فحدّث هذا الملف قبل إعادة التوزيع على نطاق واسع.",
];

export const CREDITS_PAGE_CONTENT: Record<PublicPageLanguage, PublicPageContent> = {
  en: {
    tabLabel: "Credits",
    title: "Credits & Sources",
    description:
      "Hafiz uses Quran text, study data, translations, tafsir, fonts, and related datasets from multiple sources. These notices acknowledge the source materials used in the app.",
    sections: [
      {
        id: "licenses",
        title: "Licenses",
        body: NOTICE_LICENSE_EN,
      },
      {
        id: "bundled-sources",
        title: "Bundled sources",
        bullets: NOTICE_SOURCES_EN,
        links: NOTICE_SOURCE_LINKS,
      },
      {
        id: "study-sources",
        title: "Study data and tafsir",
        bullets: CREDIT_LINES_EN,
      },
      {
        id: "attribution",
        title: "Attribution",
        body: NOTICE_ATTRIBUTION_EN,
      },
    ],
  },
  ar: {
    tabLabel: "المصادر والاعتمادات",
    title: "المصادر والاعتمادات",
    description:
      "يعتمد حافظ على نص القرآن وبيانات الدراسة والترجمات والتفاسير والخطوط وبيانات أخرى من مصادر متعددة. تعرض هذه الصفحة الإشعارات الخاصة بتلك المواد.",
    sections: [
      {
        id: "licenses",
        title: "التراخيص",
        body: NOTICE_LICENSE_AR,
      },
      {
        id: "bundled-sources",
        title: "المصادر المرفقة",
        bullets: NOTICE_SOURCES_AR,
        links: NOTICE_SOURCE_LINKS,
      },
      {
        id: "study-sources",
        title: "بيانات الدراسة والتفاسير",
        bullets: CREDIT_LINES_AR,
      },
      {
        id: "attribution",
        title: "الإسناد",
        body: NOTICE_ATTRIBUTION_AR,
      },
    ],
  },
};
