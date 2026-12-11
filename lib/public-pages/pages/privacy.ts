import type { PublicPageContent, PublicPageLanguage } from "@/lib/public-pages/types";

export const PRIVACY_PAGE_CONTENT: Record<PublicPageLanguage, PublicPageContent> = {
  en: {
    tabLabel: "Privacy Policy",
    title: "Privacy Policy",
    description:
      "This policy explains what Hafiz may store in the app, what optional online features may sync, and how to contact us about privacy requests.",
    lastUpdated: "Last updated: May 16, 2026",
    sections: [
      {
        id: "app-data",
        title: "App data",
        body: [
          "Hafiz may store study cards, review history, bookmarks, highlights, private notes, and settings in your browser or app storage.",
          "Quran reading, reflection, and review features may use app storage so your experience can continue smoothly between sessions.",
        ],
      },
      {
        id: "account-sync",
        title: "Optional account and sync data",
        body: [
          "If you sign in, Hafiz may sync account and study data through Supabase so your progress can be available across devices.",
        ],
        bullets: [
          "Email address and authentication identifiers",
          "Profile details such as username or display name",
          "Settings, study cards, review logs, bookmarks, and highlights",
          "The text and metadata of your private notes, kept private to your account",
          "Public reflections, comments and likes",
          "Wird days, review sessions and recitation mistakes, kept private to your account",
          "Board participation if you join",
        ],
      },
      {
        id: "public-content",
        title: "Public content",
        body: [
          "Public reflections, comments, likes, your username, display name and profile photo may be visible to other Hafiz users. Do not post private information in public reflection areas.",
          "Your progress is private by default. You can show your streak and juz completions on your profile, and turn that off again, in Settings > Account > Privacy and sharing. If you join the Board, people in your weekly group see your name or nickname, weekly consistency points and streak. Mistakes, grades and excused days are never shown to them.",
        ],
      },
      {
        id: "quran-foundation",
        title: "Quran Foundation connection",
        body: [
          "Hafiz includes an optional Quran Foundation connection. If you connect it, Hafiz may exchange the information needed to link your account and sync supported Quran Foundation user data.",
        ],
      },
      {
        id: "what-we-do-not-do",
        title: "What we do not do",
        bullets: [
          "We do not sell your personal data.",
          "We do not require an account for Quran reading and reflection tools.",
        ],
      },
      {
        id: "privacy-requests",
        title: "Privacy requests",
        body: [
          "For privacy questions, account data requests, or deletion requests, email privacy@hafizquran.app. For product issues and bugs, use GitHub Issues.",
        ],
        links: [
          {
            label: "Email privacy@hafizquran.app",
            href: "mailto:privacy@hafizquran.app",
            external: true,
          },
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
    tabLabel: "سياسة الخصوصية",
    title: "سياسة الخصوصية",
    description:
      "توضح هذه السياسة ما قد يخزنه حافظ داخل التطبيق، وما قد تتم مزامنته عند استخدام الميزات الاختيارية المتصلة، وكيفية التواصل بخصوص طلبات الخصوصية.",
    lastUpdated: "آخر تحديث: ١٦ مايو ٢٠٢٦",
    sections: [
      {
        id: "app-data",
        title: "بيانات التطبيق",
        body: [
          "قد يحفظ حافظ بطاقات الدراسة، وسجل المراجعة، والإشارات المرجعية، والتمييزات، والملاحظات الخاصة، والإعدادات في متصفحك أو مساحة تخزين التطبيق.",
          "قد تستخدم ميزات قراءة القرآن والتدبر والمراجعة تخزين التطبيق حتى تبقى تجربتك مستمرة بسلاسة بين الجلسات.",
        ],
      },
      {
        id: "account-sync",
        title: "بيانات الحساب والمزامنة الاختيارية",
        body: [
          "إذا سجلت الدخول، فقد يزامن حافظ بيانات الحساب والدراسة عبر Supabase حتى يتوفر تقدمك على أكثر من جهاز.",
        ],
        bullets: [
          "البريد الإلكتروني ومعرفات المصادقة",
          "بيانات الملف مثل اسم المستخدم أو الاسم المعروض",
          "الإعدادات، وبطاقات الدراسة، وسجل المراجعة، والإشارات، والتمييزات",
          "نص ملاحظاتك الخاصة وبياناتها الوصفية، وتبقى خاصة بحسابك",
          "التأملات العامة، والتعليقات، والإعجابات",
          "أيام الوِرد، وجلسات المراجعة، وأخطاء التلاوة، وتبقى خاصة بحسابك",
          "المشاركة في اللوحة إن انضممت إليها",
        ],
      },
      {
        id: "public-content",
        title: "المحتوى العام",
        body: [
          "قد تكون التأملات العامة، والتعليقات، والإعجابات، واسم المستخدم، والاسم المعروض، وصورة الملف ظاهرة لمستخدمي حافظ الآخرين. لا تنشر معلومات خاصة في مساحات التأمل العامة.",
          "تقدّمك خاص افتراضيًا. ويمكنك إظهار سلسلتك والأجزاء التي أتممتها في ملفك، وإخفاؤها مجددًا، من الإعدادات > الحساب > الخصوصية والمشاركة. وإن انضممت إلى اللوحة، يرى من في مجموعتك الأسبوعية اسمك أو لقبك ونقاط المواظبة الأسبوعية وسلسلتك. ولا تظهر لهم الأخطاء ولا التقييمات ولا أيام العذر أبدًا.",
        ],
      },
      {
        id: "quran-foundation",
        title: "الاتصال بمؤسسة Quran Foundation",
        body: [
          "يتضمن حافظ اتصالًا اختياريًا بمؤسسة Quran Foundation. إذا ربطته، فقد يتبادل حافظ المعلومات اللازمة لربط حسابك ومزامنة بيانات المستخدم المدعومة.",
        ],
      },
      {
        id: "what-we-do-not-do",
        title: "ما لا نفعله",
        bullets: [
          "لا نبيع بياناتك الشخصية.",
          "لا نطلب حسابًا لاستخدام أدوات قراءة القرآن والتدبر.",
        ],
      },
      {
        id: "privacy-requests",
        title: "طلبات الخصوصية",
        body: [
          "لأسئلة الخصوصية أو طلبات بيانات الحساب أو الحذف، راسل privacy@hafizquran.app. لمشكلات المنتج والأخطاء، استخدم GitHub Issues.",
        ],
        links: [
          {
            label: "راسل privacy@hafizquran.app",
            href: "mailto:privacy@hafizquran.app",
            external: true,
          },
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
