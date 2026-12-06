import { useMemo, type ReactNode } from "react";
import { DarkTheme, DefaultTheme, ThemeProvider, type Theme } from "@react-navigation/native";
import { useSettings } from "@/lib/settings/context";

/**
 * React Navigation paints each screen's container with its theme's background before the screen
 * draws. Its default is light gray (rgb 242), which flashed between the dark loading screen and the
 * dark Home on a cold start (Galaxy A54 check F7). The containers take the resolved theme's surface.
 */
export function navigationThemeFor(isDark: boolean, surface: string): Theme {
  const base = isDark ? DarkTheme : DefaultTheme;
  return { ...base, colors: { ...base.colors, background: surface, card: surface } };
}

export function NavigationTheme({ children }: { children: ReactNode }) {
  const { isDark, themeSurface } = useSettings();
  const theme = useMemo(() => navigationThemeFor(isDark, themeSurface), [isDark, themeSurface]);
  return <ThemeProvider value={theme}>{children}</ThemeProvider>;
}
