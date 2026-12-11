import type { PublicPageContent, PublicPageLanguage } from "@/lib/public-pages/types";

export const TERMS_PAGE_CONTENT: Record<PublicPageLanguage, PublicPageContent> = {
  en: {
    tabLabel: "Terms of Service",
    title: "Terms of Service",
    description:
      "These terms describe the public preview status of Hafiz and the basic rules for using the app and its online features.",
    lastUpdated: "Last updated: May 16, 2026",
    sections: [
      {
        id: "public-preview",
        title: "Public preview",
        body: [
          "Hafiz is currently provided as an early public preview. Features may change, break, or be removed while the app is still being prepared for wider public use.",
        ],
      },
      {
        id: "study-tool",
        title: "Educational and study tool",
        body: [
          "Hafiz is a Quran reading, reflection, and memorization tool. It is not a substitute for qualified teachers, scholars, or local religious guidance.",
        ],
      },
      {
        id: "accounts-sync",
        title: "Accounts and sync",
        body: [
          "You may use the core reading experience without an account. Optional account features, cloud sync, reflections and Board features require online services and may be unavailable at times.",
          "You are responsible for keeping your account credentials secure and for the content you publish through public features.",
        ],
      },
      {
        id: "community-conduct",
        title: "Community conduct",
        bullets: [
          "Use public reflections and comments respectfully.",
          "Do not post unlawful, abusive, spam, or private personal information.",
          "Content that harms the experience for other users may be removed.",
        ],
      },
      {
        id: "source-terms",
        title: "Content and source terms",
        body: [
          "Hafiz includes Quran text, fonts, translations, tafsir, tajweed, morphology, and related datasets from third-party sources. Those materials remain subject to their original source terms and notices.",
          "The Hafiz source code is licensed separately from bundled third-party content.",
        ],
      },
      {
        id: "availability",
        title: "Availability and warranty",
        body: [
          "Hafiz is provided as-is during this preview. We aim to keep the app useful and respectful, but we do not guarantee uninterrupted availability, perfect accuracy, or that every feature will remain unchanged.",
        ],
      },
      {
        id: "contact",
        title: "Contact",
        body: [
          "For support or legal questions, email support@hafizquran.app. For bugs and product requests, use GitHub Issues.",
        ],
        links: [
          {
            label: "GitHub Issues",
            href: "https://github.com/71iq/Hafiz/issues",
            external: true,
          },
        ],
      },
    ],
  },
  ar: {
    tabLabel: "شروط الخدمة",
    title: "شروط الخدمة",
    description:
      "توضح هذه الشروط حالة حافظ كمعاينة عامة، والقواعد الأساسية لاستخدام التطبيق وميزاته المتصلة.",
    lastUpdated: "آخر تحديث: ١٦ مايو ٢٠٢٦",
    sections: [
      {
        id: "public-preview",
        title: "المعاينة العامة",
        body: [
          "يُقدَّم حافظ حاليًا كمعاينة عامة مبكرة. قد تتغير الميزات أو تتعطل أو تُزال أثناء تجهيز التطبيق للاستخدام العام الأوسع.",
        ],
      },
      {
        id: "study-tool",
        title: "أداة تعليم ودراسة",
        body: [
          "حافظ أداة لقراءة القرآن والتدبر وتثبيت الحفظ. لا يغني عن المعلمين المؤهلين أو أهل العلم أو الإرشاد الديني المحلي.",
        ],
      },
      {
        id: "accounts-sync",
        title: "الحسابات والمزامنة",
        body: [
          "يمكنك استخدام تجربة القراءة الأساسية دون حساب. أما ميزات الحساب الاختيارية والمزامنة السحابية والتأملات واللوحة فتحتاج إلى خدمات متصلة وقد لا تكون متاحة دائمًا.",
          "أنت مسؤول عن حماية بيانات حسابك وعن المحتوى الذي تنشره عبر الميزات العامة.",
        ],
      },
      {
        id: "community-conduct",
        title: "السلوك المجتمعي",
        bullets: [
          "استخدم التأملات والتعليقات العامة باحترام.",
          "لا تنشر محتوى مخالفًا أو مسيئًا أو عشوائيًا أو معلومات شخصية خاصة.",
          "قد نزيل المحتوى الذي يضر بتجربة المستخدمين الآخرين.",
        ],
      },
      {
        id: "source-terms",
        title: "المحتوى وشروط المصادر",
        body: [
          "يتضمن حافظ نص القرآن، وخطوطًا، وترجمات، وتفاسير، وبيانات تجويد وصرف وبيانات مرتبطة من مصادر خارجية. تبقى هذه المواد خاضعة لشروط مصادرها الأصلية وإشعاراتها.",
          "تُرخَّص شيفرة حافظ المصدرية بشكل منفصل عن المحتوى الخارجي المرفق.",
        ],
      },
      {
        id: "availability",
        title: "الإتاحة والضمان",
        body: [
          "يُقدَّم حافظ كما هو خلال هذه المعاينة. نسعى إلى إبقاء التطبيق نافعًا ومحترمًا، لكننا لا نضمن الإتاحة المستمرة أو الدقة الكاملة أو بقاء كل ميزة دون تغيير.",
        ],
      },
      {
        id: "contact",
        title: "التواصل",
        body: [
          "للدعم أو الأسئلة القانونية، راسل support@hafizquran.app. للأخطاء وطلبات المنتج، استخدم GitHub Issues.",
        ],
        links: [
          {
            label: "بلاغات GitHub",
            href: "https://github.com/71iq/Hafiz/issues",
            external: true,
          },
        ],
      },
    ],
  },
};
