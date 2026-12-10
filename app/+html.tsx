import { THEME_PALETTES } from "@/lib/settings/theme-palettes";

// This file is web-only and used to configure the root HTML for every
// web page during static rendering.
// The contents of this function only run in Node.js environments and
// do not have access to the DOM or browser APIs.
export default function Root({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />

        <title>Hafiz</title>
        <meta
          name="description"
          content="Hafiz helps you memorize through reflection with Mushaf reading, word study, tafsir, private notes, and review tools."
        />
        <link rel="canonical" href="https://hafizquran.app" />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Hafiz" />
        <meta property="og:title" content="Hafiz" />
        <meta
          property="og:description"
          content="Memorize through reflection with Mushaf reading, word study, tafsir, private notes, and review tools."
        />
        <meta property="og:url" content="https://hafizquran.app" />
        <meta property="og:image" content="https://hafizquran.app/icon.png?v=2" />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content="Hafiz" />
        <meta
          name="twitter:description"
          content="Memorize through reflection with Mushaf reading, word study, tafsir, private notes, and review tools."
        />
        <meta name="twitter:image" content="https://hafizquran.app/icon.png?v=2" />

        {/* Favicon / tab icon */}
        <link rel="icon" type="image/png" sizes="48x48" href="/favicon.png?v=2" />
        <link rel="shortcut icon" type="image/png" href="/favicon.png?v=2" />

        {/* PWA / Add-to-Home */}
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="theme-color" content="#FFFFFF" />
        <meta name="application-name" content="Hafiz" />

        {/* iOS Add-to-Home */}
        <link rel="apple-touch-icon" href="/icon.png?v=2" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Hafiz" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />

        {/* The pages' Content-Security-Policy forbids evaluating text as script. zod reads this
            global when it loads and then skips its \`new Function\` test, which the browser would
            report as a policy violation on every page. It must run before the app bundle. */}
        <script dangerouslySetInnerHTML={{ __html: zodWithoutEvalScript }} />

        <script dangerouslySetInnerHTML={{ __html: startupThemeScript }} />

        {/* Allow the document body to overflow by 1px so mobile browsers
            register a scrollable page and collapse their URL bar. #root stays
            clipped to the dynamic viewport (100dvh) so internal lists keep
            working exactly as before. */}
        <style dangerouslySetInnerHTML={{ __html: urlBarHideStyles }} />

        {/* On first load, nudge window scroll so iOS/Android immediately hide
            the URL bar instead of waiting for the user to scroll the body. */}
        <script dangerouslySetInnerHTML={{ __html: urlBarHideScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

const zodWithoutEvalScript = `globalThis.__zod_globalConfig = { jitless: true };`;

const urlBarHideStyles = `
html {
  /* Body needs to be the scroll container, not html — iOS only hides the
     URL bar when a body-level scroll is observed. */
  overflow: hidden;
  height: 100%;
}
body {
  margin: 0;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(13, 148, 136, 0.55) transparent;
  /* Anchor the visible content to the large viewport and add a sliver of
     extra height so window scroll is always possible. */
  min-height: calc(100dvh + 1px);
  background-color: rgb(var(--color-surface, 255 255 255));
  /* Prefer smooth momentum on iOS so the scroll-to-1px nudge doesn't feel
     sudden. */
  -webkit-overflow-scrolling: touch;
}
#root {
  height: 100dvh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
* {
  scrollbar-width: thin;
  scrollbar-color: rgba(13, 148, 136, 0.55) transparent;
}
*::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
*::-webkit-scrollbar-track {
  background: transparent;
}
*::-webkit-scrollbar-thumb {
  background: rgba(13, 148, 136, 0.45);
  border: 2px solid transparent;
  border-radius: 999px;
  background-clip: padding-box;
}
*::-webkit-scrollbar-thumb:hover {
  background: rgba(13, 148, 136, 0.7);
  border: 2px solid transparent;
  background-clip: padding-box;
}
*::-webkit-scrollbar-corner {
  background: transparent;
}
@media (prefers-color-scheme: dark) {
  * {
    scrollbar-color: rgba(45, 212, 191, 0.55) transparent;
  }
  *::-webkit-scrollbar-thumb {
    background: rgba(45, 212, 191, 0.45);
    border: 2px solid transparent;
    background-clip: padding-box;
  }
  *::-webkit-scrollbar-thumb:hover {
    background: rgba(45, 212, 191, 0.7);
    border: 2px solid transparent;
    background-clip: padding-box;
  }
}`;

const urlBarHideScript = `
(function () {
  var nudge = function () {
    if (window.scrollY < 1) {
      window.scrollTo(0, 1);
    }
  };
  var run = function () {
    nudge();
    // Retry — some mobile browsers ignore the first scroll call before the
    // page is fully settled.
    setTimeout(nudge, 0);
    setTimeout(nudge, 300);
    setTimeout(nudge, 900);
  };
  if (document.readyState === 'complete') {
    run();
  } else {
    window.addEventListener('load', run, { once: true });
  }
  window.addEventListener('orientationchange', function () { setTimeout(nudge, 200); });
})();
`;

const startupThemeScript = `
(function () {
  try {
    var cachedLanguage = window.localStorage.getItem("hafiz_ui_language");
    var startupLanguage =
      cachedLanguage === "ar" || cachedLanguage === "en"
        ? cachedLanguage
        : window.navigator && window.navigator.language && window.navigator.language.toLowerCase().indexOf("ar") === 0
          ? "ar"
          : "en";
    document.documentElement.setAttribute("lang", startupLanguage);
    document.documentElement.setAttribute("dir", startupLanguage === "ar" ? "rtl" : "ltr");
    var palettes = ${JSON.stringify(THEME_PALETTES)};
    var isPalette = function (value) {
      return value === "beige" || value === "white" || value === "dark" || value === "amoled";
    };
    var normalizeTheme = function (value) {
      if (value === "light") return "beige";
      if (isPalette(value) || value === "system") return value;
      return null;
    };
    var systemTheme =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "white";
    var theme = normalizeTheme(window.localStorage.getItem("hafiz_theme")) || "system";
    var effectiveTheme = theme === "system" ? systemTheme : theme;
    var palette = palettes[effectiveTheme] || palettes.white;
    var root = document.documentElement;
    Object.keys(palette.variables).forEach(function (name) {
      root.style.setProperty(name, palette.variables[name]);
    });
    root.style.backgroundColor = palette.surface;
    var themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute("content", palette.surface);
    var statusBarMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (statusBarMeta) {
      statusBarMeta.setAttribute("content", effectiveTheme === "dark" || effectiveTheme === "amoled" ? "black-translucent" : "default");
    }
  } catch (error) {}
})();
`;
