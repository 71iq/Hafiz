import { DarkTheme, DefaultTheme } from "@react-navigation/native";
import { navigationThemeFor } from "@/components/settings/NavigationTheme";
import { THEME_COLORS } from "@/lib/settings/context";

describe("navigationThemeFor", () => {
  it("paints screen containers with the resolved theme's surface instead of React Navigation's light gray", () => {
    const dark = navigationThemeFor(true, THEME_COLORS.dark.surface);
    expect(dark.dark).toBe(true);
    expect(dark.colors.background).toBe("#0A0A0A");
    expect(dark.colors.card).toBe("#0A0A0A");
    expect(dark.colors.text).toBe(DarkTheme.colors.text);
    expect(DefaultTheme.colors.background).toBe("rgb(242, 242, 242)");

    for (const palette of ["white", "beige", "amoled"] as const) {
      const theme = navigationThemeFor(palette === "amoled", THEME_COLORS[palette].surface);
      expect(theme.colors.background).toBe(THEME_COLORS[palette].surface);
    }
  });
});
