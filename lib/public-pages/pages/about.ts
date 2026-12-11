import type { PublicPageContent, PublicPageLanguage } from "@/lib/public-pages/types";

export const ABOUT_PAGE_CONTENT: Record<PublicPageLanguage, PublicPageContent> = {
  en: {
    tabLabel: "About Hafiz",
    eyebrow: "About Hafiz",
    title: "Memorize through reflection",
    description:
      "Hafiz is an independent, founder-maintained Quran app focused on reading, reflection, and steady memorization. It is currently in early public preview.",
    sections: [
      {
        id: "what-hafiz-does",
        title: "What Hafiz does",
        body: [
          "Hafiz helps you memorize through reflection: read the ayah carefully, study its words, write what it opens for you, then return to it with a calm review rhythm.",
          "The app brings together QCF2 page fonts for Quran display, word-level study data, tafsir, translations, private notes, and review tools. Review scheduling uses FSRS as a supporting tool.",
        ],
      },
      {
        id: "preview-status",
        title: "Public preview status",
        body: [
          "Hafiz is available for a small group of people to view and try, but it should still be treated as a preview. Some features, polish, and policies are still being completed.",
          "Issues are welcome for bugs, content corrections, accessibility problems, and feature requests. The project is not accepting outside code contributions or unsolicited pull requests yet.",
        ],
        links: [
          {
            label: "Open GitHub Issues",
            href: "https://github.com/71iq/Hafiz/issues",
            external: true,
          },
        ],
      },
      {
        id: "contact",
        title: "Contact",
        body: [
          "For support or general questions, email support@hafizquran.app. For privacy requests, email privacy@hafizquran.app.",
        ],
        links: [
          {
            label: "Privacy Policy",
            href: "/privacy",
          },
          {
            label: "Terms of Service",
            href: "/terms",
          },
        ],
      },
    ],
  },
  ar: {
    tabLabel: "عن حافظ",
    eyebrow: "عن حافظ",
    title: "احفظ بالتدبر",
    description:
      "حافظ تطبيق قرآني مستقل يشرف عليه مؤسسه، ويركز على القراءة والتدبر وتثبيت الحفظ بهدوء. التطبيق حاليًا في مرحلة معاينة عامة مبكرة.",
    sections: [
      {
        id: "what-hafiz-does",
        title: "ماذا يقدم حافظ",
        body: [
          "يساعدك حافظ على الحفظ بالتدبر: تقرأ الآية بتأن، وتدرس كلماتها، وتكتب ما يفتح الله لك فيها، ثم تعود إليها بإيقاع مراجعة هادئ.",
          "يجمع التطبيق بين خطوط QCF2 لعرض المصحف، وبيانات دراسة الكلمات، والتفسير، والترجمات، والملاحظات الخاصة، وأدوات المراجعة. وتستخدم جدولة المراجعة FSRS كأداة مساعدة.",
        ],
      },
      {
        id: "preview-status",
        title: "حالة المعاينة العامة",
        body: [
          "حافظ متاح الآن لعدد محدود من الأشخاص للاطلاع والتجربة، لكنه ما زال في مرحلة معاينة. بعض الميزات والتفاصيل والسياسات ما زالت قيد الإكمال.",
          "نرحب بفتح بلاغات للمشكلات، وتصحيحات المحتوى، وملاحظات الوصول، وطلبات الميزات. لا يقبل المشروع مساهمات برمجية خارجية أو طلبات سحب غير مطلوبة في هذه المرحلة.",
        ],
        links: [
          {
            label: "افتح البلاغات على GitHub",
            href: "https://github.com/71iq/Hafiz/issues",
            external: true,
          },
        ],
      },
      {
        id: "contact",
        title: "التواصل",
        body: [
          "للدعم أو الأسئلة العامة: support@hafizquran.app. لطلبات الخصوصية: privacy@hafizquran.app.",
        ],
        links: [
          {
            label: "سياسة الخصوصية",
            href: "/privacy",
          },
          {
            label: "شروط الخدمة",
            href: "/terms",
          },
        ],
      },
    ],
  },
};
