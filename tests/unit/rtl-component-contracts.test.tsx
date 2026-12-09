import React from "react";
import { StyleSheet, Text as RNText, View } from "react-native";
import { useForm } from "react-hook-form";
import { fireEvent, render } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AchievementProgressBar } from "@/components/achievements/AchievementProgressBar";
import { AuthFormNotice, AuthRouteLink, AuthScreenShell, AuthUnavailableState } from "@/components/auth/AuthScreenShell";
import { FontSizeControl } from "@/components/mushaf/FontSizeControl";
import { JuzNameText } from "@/components/mushaf/JuzNameText";
import { MushafIndicator } from "@/components/mushaf/MushafIndicator";
import { DefaultDeckProgressChart } from "@/components/progress/DefaultDeckProgressChart";
import { ProfileIdentity } from "@/components/profile/ProfileIdentity";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field, FieldMessage } from "@/components/ui/Field";
import { FormTextField } from "@/components/ui/FormTextField";
import { Input } from "@/components/ui/Input";
import { DisclosureRow, MirroredRow } from "@/components/ui/MirroredRow";
import { Progress } from "@/components/ui/Progress";
import { OverlayFooter, OverlayHeader } from "@/components/ui/ResponsiveOverlay";
import { Text } from "@/components/ui/Text";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { toArabicNumber } from "@/lib/arabic";
import { FONT_SIZE_STEPS } from "@/lib/settings/context";
import { textAlignForDirection } from "@/lib/ui/direction";
import { makeSettings, type MockSettings } from "../jest/settings";
import {
  expectFlexDirectionForDir,
  expectInputTextAlignStart,
  expectTextAlignStart,
  expectWritingDirection,
  findAncestorByClassName,
  flattenStyle,
  getStyleValue,
  renderWithDirection,
  type RtlTestNode,
} from "../rtl/rtl-test-utils";

const mockSetFontSizeIndex = jest.fn();
const mockUseSettings = jest.fn();
const mockIsQuranCommonFontLoaded = jest.fn();
const mockLoadQuranCommonFont = jest.fn();
const mockJuzNameGlyph = jest.fn();
const mockJuzNumberGlyph = jest.fn();

let mockSettingsState: MockSettings;

jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: "light", setColorScheme: jest.fn() }),
  vars: (variables: Record<string, string>) => variables,
}));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockUseSettings(),
}));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranCommonFontLoaded: () => mockIsQuranCommonFontLoaded(),
  juzNameGlyph: (juz: number) => mockJuzNameGlyph(juz),
  juzNumberGlyph: (juz: number) => mockJuzNumberGlyph(juz),
  loadQuranCommonFont: () => mockLoadQuranCommonFont(),
  quranCommonFontName: () => "QuranCommon",
}));

const setMockSettings = (overrides: Partial<MockSettings> = {}) => {
  mockSettingsState = makeSettings({ fontSizeIndex: 1, setFontSizeIndex: mockSetFontSizeIndex, ...overrides });
};
const safeAreaMetrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const renderInSafeArea = (ui: React.ReactElement) => render(<SafeAreaProvider initialMetrics={safeAreaMetrics}>{ui}</SafeAreaProvider>);

function findByClassName(nodes: RtlTestNode[], token: string): RtlTestNode {
  const node = nodes.find((item) => typeof item.props.className === "string" && item.props.className.includes(token));
  if (!node) throw new Error(`No node with className containing ${token}`);
  return node;
}

function findAncestorByStyleValue(node: RtlTestNode, key: string, value: unknown): RtlTestNode {
  let current = node.parent;
  while (current) {
    if (flattenStyle(current.props.style)[key] === value) return current;
    current = current.parent;
  }
  throw new Error(`No ancestor with style ${key}=${String(value)}`);
}

function TestFormTextField({ dir = "rtl" as const, error = "Required" }) {
  const { control } = useForm<{ email: string }>({ defaultValues: { email: "hafiz@example.com" } });
  return <FormTextField control={control} name="email" label="Email" error={error} dir={dir} inputProps={{ testID: "form-email-input" }} />;
}

describe("RTL component contracts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setMockSettings();
    mockUseSettings.mockImplementation(() => mockSettingsState);
    mockIsQuranCommonFontLoaded.mockReturnValue(true);
    mockLoadQuranCommonFont.mockResolvedValue(undefined);
    mockJuzNameGlyph.mockImplementation((juz: number) => `JUZ-NAME-${juz}`);
    mockJuzNumberGlyph.mockImplementation((juz: number) => `JUZ-${juz}`);
  });

  it("keeps direction helpers, MirroredRow, DisclosureRow, Text, Button, Field, Input, FormTextField, and ToggleGroup RTL-safe", () => {
    expect([
      textAlignForDirection("ltr", "start"),
      textAlignForDirection("rtl", "start"),
      textAlignForDirection("ltr", "end"),
      textAlignForDirection("rtl", "end"),
      textAlignForDirection("ltr", "center"),
      textAlignForDirection("rtl", "center"),
    ]).toEqual(["left", "right", "right", "left", "center", "center"]);

    const row = renderWithDirection(<MirroredRow testID="mirrored-row"><RNText>Leading</RNText><RNText>Trailing</RNText></MirroredRow>, "rtl");
    const mirroredRow = row.getByTestId("mirrored-row");
    expect(mirroredRow.props.className).toContain("flex-row-reverse");
    expect(getStyleValue(mirroredRow, "direction")).toBe("ltr");
    expect(getStyleValue(mirroredRow, "flexDirection")).toBe("row-reverse");

    const disclosure = renderWithDirection(
      <DisclosureRow testID="disclosure-row" leading={<RNText>Icon</RNText>} trailing={<RNText>Chevron</RNText>}><RNText>Value</RNText></DisclosureRow>,
      "rtl",
    );
    const dRow = disclosure.getByTestId("disclosure-row");
    const dStyle = typeof dRow.props.style === "function" ? flattenStyle(dRow.props.style({ pressed: false })) : flattenStyle(dRow.props.style);
    expect(dStyle).toMatchObject({ direction: "ltr", flexDirection: "row-reverse" });
    for (const cls of ["flex-row-reverse", "w-full", "items-center", "justify-between", "gap-3"]) expect(dRow.props.className).toContain(cls);
    const content = findAncestorByClassName(disclosure.getByText("Value"), "min-w-0");
    expect(content.props.className).toContain("flex-1");
    expect(content.props.className).toContain("items-end");
    const trailing = findAncestorByClassName(disclosure.getByText("Chevron"), "shrink-0");
    expect(trailing.props.className).toContain("h-9");
    expect(trailing.props.className).toContain("w-9");

    const ltrText = renderWithDirection(<Text>English</Text>, "ltr").getByText("English");
    expectTextAlignStart(ltrText, "ltr");
    expectWritingDirection(ltrText, "ltr");
    const rtlText = renderWithDirection(<Text>العربية</Text>, "rtl").getByText("العربية");
    expectTextAlignStart(rtlText, "rtl");
    expectWritingDirection(rtlText, "rtl");
    expect(getStyleValue(renderWithDirection(<Text align="center">Centered</Text>, "rtl").getByText("Centered"), "textAlign")).toBe("center");

    const ltrBtn = renderWithDirection(<Button label="Save" testID="save-button" />, "ltr");
    expect(ltrBtn.getByTestId("save-button").props.className).toContain("flex-row");
    expect(ltrBtn.getByTestId("save-button").props.className).toContain("gap-2");
    expect(ltrBtn.getByTestId("save-button").props.className).not.toContain("flex-row-reverse");
    expectWritingDirection(ltrBtn.getByText("Save"), "ltr");

    const rtlBtn = renderWithDirection(<Button label="Save" testID="save-button" dir="rtl" />, "ltr");
    const rtlBtnNode = rtlBtn.getByTestId("save-button");
    expect(rtlBtnNode.props.className).toContain("flex-row-reverse");
    expectWritingDirection(rtlBtn.getByText("Save"), "rtl");
    const btnStyle = typeof rtlBtnNode.props.style === "function" ? flattenStyle(rtlBtnNode.props.style({ pressed: true })) : flattenStyle(rtlBtnNode.props.style);
    expect(btnStyle.transform).toEqual(expect.arrayContaining([{ scale: expect.any(Number) }]));
    expect(btnStyle.transform).not.toEqual(expect.arrayContaining([{ scaleX: -1 }]));

    const fieldView = renderWithDirection(<Field testID="field"><FieldMessage>Required</FieldMessage></Field>, "rtl");
    expect(fieldView.getByTestId("field").props.className).toContain("items-end");
    expect(getStyleValue(fieldView.getByTestId("field"), "direction")).toBe("ltr");
    expectTextAlignStart(fieldView.getByText("Required"), "rtl");
    expectWritingDirection(fieldView.getByText("Required"), "rtl");

    const searchView = renderWithDirection(
      <Input testID="search-input" dir="rtl" placeholder="Search" startIcon={<RNText>S</RNText>} endIcon={<RNText>E</RNText>} />,
      "ltr",
    );
    const searchInput = searchView.getByTestId("search-input");
    expect(findAncestorByClassName(searchInput, "flex-row-reverse").props.className).toContain("flex-row-reverse");
    expectInputTextAlignStart(searchInput, "rtl");
    expectWritingDirection(searchInput, "rtl");

    const borderView = renderWithDirection(
      <><Input testID="wrapped" invalid startIcon={<RNText>S</RNText>} /><Input testID="plain" invalid /><Input testID="idle" /></>,
      "ltr",
    );
    const borderClasses = (node: RtlTestNode) => String(node.props.className).split(/\s+/).filter((t) => /^(dark:)?border(-|$)/.test(t));
    expect(borderClasses(borderView.getByTestId("wrapped"))).toEqual([]);
    expect(borderClasses(findAncestorByClassName(borderView.getByTestId("wrapped"), "flex-row"))).toEqual(["border", "border-red-600", "dark:border-red-400"]);
    expect(borderClasses(borderView.getByTestId("plain"))).toEqual(["border", "border-red-600", "dark:border-red-400"]);
    expect(borderClasses(borderView.getByTestId("idle"))).toEqual([]);

    const formErr = renderWithDirection(<TestFormTextField />, "ltr");
    const formInput = formErr.getByTestId("form-email-input");
    expectInputTextAlignStart(formInput, "rtl");
    expectWritingDirection(formInput, "rtl");
    expect(formInput.props).toMatchObject({ value: "hafiz@example.com", accessibilityLabel: "Email", placeholder: "Email" });
    expect(formErr.queryByText("Email", { includeHiddenElements: true })).toBeNull();
    expectTextAlignStart(formErr.getByText("Required"), "rtl");
    expectWritingDirection(formErr.getByText("Required"), "rtl");
    expect(String(formInput.props.className)).not.toContain("border-warm-300");

    const formIdle = renderWithDirection(<TestFormTextField error="" />, "ltr");
    expect(String(formIdle.getByTestId("form-email-input").props.className)).toContain("border-warm-300");
    expect(String(formIdle.getByTestId("form-email-input").props.className)).toContain("dark:border-neutral-700");

    const onValueChange = jest.fn();
    const toggle = renderWithDirection(
      <ToggleGroup testID="toggle" value="root" onValueChange={onValueChange} items={[{ value: "text", label: "Text" }, { value: "root", label: "Root" }, { value: "page", label: "Page", icon: <View testID="page-icon" /> }]} />,
      "rtl",
    );
    const tContainer = toggle.UNSAFE_getByType(View);
    expect(tContainer.props.className).toContain("flex-row-reverse");
    expectFlexDirectionForDir(tContainer, "rtl");
    expect(getStyleValue(tContainer, "direction")).toBe("ltr");
    const rootLbl = toggle.getByText("Root");
    const pageLbl = toggle.getByText("Page");
    expectWritingDirection(rootLbl, "rtl");
    const selectedBtn = findAncestorByClassName(rootLbl, "bg-surface-bright");
    expect(findAncestorByClassName(pageLbl, "gap-1.5").props.className).toContain("flex-row-reverse");
    expect(pageLbl.props.className).not.toContain("mr-1.5");
    expect(pageLbl.props.className).not.toContain("ml-1.5");
    fireEvent.press(selectedBtn as any);
    expect(onValueChange).toHaveBeenCalledWith("root");
  });

  it("mirrors ResponsiveOverlay header/footer and preserves stacked footer ordering", () => {
    setMockSettings({ isRTL: true, uiLanguage: "ar" });
    const { getByText } = renderInSafeArea(
      <>
        <OverlayHeader title="Settings" subtitle="Reader controls" leading={<RNText>Lead</RNText>} actions={<RNText>Action</RNText>} onClose={jest.fn()} isRTL />
        <OverlayFooter isRTL><RNText>Cancel</RNText><RNText>Confirm</RNText></OverlayFooter>
      </>,
    );
    for (const node of [getByText("Settings"), getByText("Reader controls")]) {
      expectTextAlignStart(node, "rtl");
      expectWritingDirection(node, "rtl");
    }
    expect(findAncestorByClassName(getByText("Settings"), "flex-row-reverse").props.style).toMatchObject({ direction: "ltr" });
    expect(findAncestorByClassName(getByText("Cancel"), "flex-row-reverse").props.style).toMatchObject({ direction: "ltr" });

    type Node = { parent: Node | null; props: { style?: unknown } };
    const rowOf = (node: Node) => {
      for (let cur: Node | null = node; cur; cur = cur.parent) {
        const st = StyleSheet.flatten(cur.props.style as never) as { direction?: string; flexDirection?: string } | undefined;
        if (st?.direction === "ltr" && (st.flexDirection === "row" || st.flexDirection === "row-reverse")) return st;
      }
      throw new Error("no footer row");
    };
    for (const isRTL of [true, false]) {
      setMockSettings({ isRTL, uiLanguage: isRTL ? "ar" : "en" });
      const single = renderInSafeArea(<OverlayFooter isRTL={isRTL} stacked><RNText>Done</RNText></OverlayFooter>);
      expect(rowOf(single.getByText("Done") as never).flexDirection).toBe(isRTL ? "row-reverse" : "row");
      single.unmount();
      const pair = renderInSafeArea(<OverlayFooter isRTL={isRTL} stacked><RNText>Cancel</RNText><RNText>Confirm</RNText></OverlayFooter>);
      const dirs: string[] = [];
      for (let n: Node | null = pair.getByText("Confirm") as unknown as Node; n; n = n.parent) {
        const flat = StyleSheet.flatten(n.props.style as never) as { flexDirection?: string } | undefined;
        if (flat?.flexDirection) dirs.push(flat.flexDirection);
      }
      expect(dirs).toContain("column-reverse");
      pair.unmount();
    }
  });

  it("renders ConfirmDialog tones, emphasis, and explicit RTL chrome", () => {
    setMockSettings({ isRTL: false, uiLanguage: "en" });
    const icons = (view: ReturnType<typeof renderInSafeArea>, cls: string) =>
      view.UNSAFE_root.findAll((n: RtlTestNode) => typeof n.props?.className === "string" && n.props.className.includes(cls)).length;
    const renderDlg = (props: Partial<React.ComponentProps<typeof ConfirmDialog>>) =>
      renderInSafeArea(
        <ConfirmDialog visible title="Leave?" message="Already saved." cancelLabel="Keep" confirmLabel="Leave" isDark={false} onCancel={jest.fn()} onConfirm={jest.fn()} {...props} />,
      );

    for (const [props, warn, info] of [
      [{ destructive: true }, true, false],
      [{}, false, true],
      [{ tone: "neutral" as const }, false, false],
    ] as const) {
      const v = renderDlg(props);
      expect(icons(v, "bg-red-500/10") > 0).toBe(warn);
      expect(icons(v, "bg-primary-accent/10") > 0).toBe(info);
      v.unmount();
    }

    const stay = renderDlg({ tone: "neutral", emphasis: "cancel" });
    expect(stay.getByText("Keep").props.className).toContain("text-white");
    expect(stay.getByText("Leave").props.className).not.toContain("text-white");
    stay.unmount();

    setMockSettings({ isRTL: true, uiLanguage: "ar" });
    const rtl = renderDlg({ isRTL: true });
    expectTextAlignStart(rtl.getByText("Already saved."), "rtl");
    expectWritingDirection(rtl.getByText("Already saved."), "rtl");
    expect(findAncestorByClassName(rtl.getByText("Keep"), "flex-row-reverse").props.style).toMatchObject({ direction: "ltr" });
  });

  it("mirrors AuthShell, FontSizeControl, MushafIndicator, JuzNameText, Progress, DefaultDeckProgressChart, and ProfileIdentity", () => {
    const onRoutePress = jest.fn();
    const auth = renderInSafeArea(
      <>
        <AuthScreenShell locale="ar" title="Login" subtitle="Welcome back" appName="Hafiz" brandHeadline="Review with care" backLabel="Back" onBack={jest.fn()}>
          <RNText>Form content</RNText>
        </AuthScreenShell>
        <AuthFormNotice message="Check your email" tone="success" dir="rtl" />
        <AuthRouteLink prompt="Need an account?" action="Sign up" dir="rtl" onPress={onRoutePress} />
        <AuthUnavailableState title="Unavailable" subtitle="Try again later" dir="rtl" />
      </>,
    );
    expectWritingDirection(auth.getByText("Login"), "rtl");
    expect(findAncestorByStyleValue(auth.getByLabelText("Back"), "flexDirection", "row-reverse")).toBeTruthy();
    expect(findAncestorByStyleValue(auth.getByText("Need an account?"), "flexDirection", "row-reverse")).toBeTruthy();
    expectWritingDirection(auth.getByText("Check your email"), "rtl");
    expectWritingDirection(auth.getByText("Unavailable"), "rtl");
    fireEvent.press(auth.getByText("Sign up"));
    expect(onRoutePress).toHaveBeenCalledTimes(1);

    const onChangeStart = jest.fn();
    setMockSettings({ fontSizeIndex: 1, isRTL: true, uiLanguage: "ar" });
    const fsc = render(<FontSizeControl onChangeStart={onChangeStart} />);
    const fscRoot = findByClassName(fsc.UNSAFE_getAllByType(View), "gap-2");
    expect(fscRoot.props.className).toContain("flex-row-reverse");
    expect(getStyleValue(fscRoot, "direction")).toBe("ltr");
    const stepText = fsc.getByText(`${toArabicNumber(2)}/${toArabicNumber(FONT_SIZE_STEPS.length)}`);
    expectWritingDirection(stepText, "rtl");
    fireEvent.press(fsc.getByTestId("font-size-decrease"));
    fireEvent.press(fsc.getByTestId("font-size-increase"));
    expect(onChangeStart).toHaveBeenCalledTimes(2);
    expect(mockSetFontSizeIndex).toHaveBeenNthCalledWith(1, 0);
    expect(mockSetFontSizeIndex).toHaveBeenNthCalledWith(2, 2);

    const ind = render(<MushafIndicator surahName="Al-Fatihah" juz={2} />);
    const indRoot = ind.UNSAFE_getAllByType(View)[0];
    expect(indRoot.props.className).toContain("flex-row-reverse");
    expect(flattenStyle(indRoot.props.style).direction).toBe("ltr");
    expectTextAlignStart(ind.getByText(/Al-Fatihah/), "rtl");
    expectWritingDirection(ind.getByText(/Al-Fatihah/), "rtl");
    expect(getStyleValue(ind.getByText("JUZ-2"), "fontFamily")).toBe("QuranCommon");
    expectWritingDirection(ind.getByText("JUZ-2"), "ltr");

    expect(render(<JuzNameText enabled={false} fallback="Juz 4" juz={4} />).getByText("Juz 4").props.accessibilityLabel).toBe("Juz 4");
    expect(mockLoadQuranCommonFont).not.toHaveBeenCalled();

    const prog = renderWithDirection(<Progress testID="progress" value={45} />, "rtl");
    expect(getStyleValue(prog.getByTestId("progress"), "alignItems")).toBe("flex-end");
    const progFill = findByClassName(prog.UNSAFE_getAllByType(View), "bg-primary-accent");
    expect(getStyleValue(progFill, "width")).toBe("45%");
    expect(getStyleValue(progFill, "transform")).toBeUndefined();

    const ach = render(<AchievementProgressBar current={4} target={8} />);
    expect(getStyleValue(findByClassName(ach.UNSAFE_getAllByType(View), "overflow-hidden"), "alignItems")).toBe("flex-end");
    const achFill = findByClassName(ach.UNSAFE_getAllByType(View), "bg-primary-accent");
    expect(getStyleValue(achFill, "width")).toBe("50%");
    expect(getStyleValue(achFill, "transform")).toBeUndefined();

    const chart = render(
      <DefaultDeckProgressChart
        items={[{ key: "retention", deckId: "smart-retention", isSmartDeck: true, color: "#14b8a6", total: 7, startedCount: 7, newCount: 0, dueCount: 7, daily: true }]}
        isDark={false}
        isRTL
        s={{
          smartDeckRetentionTitle: "Retention",
          smartDeckMutashabihatTitle: "Mutashabihat",
          smartDeckSimilarTailsTitle: "Similar Tails",
          smartDeckQiraatTitle: "Qiraat",
          smartDeckReasonsTitle: "Reasons of Revelation",
          "achievementCategory.vocab": "Vocabulary",
          vocabDeckTitle: "Vocabulary",
          progressDefaultDecks: "Default Deck Progress",
          flashcardsTotalCards: "Total Cards",
          progressDeckStarted: "Started",
          flashcardsNewCards: "New",
          deckCardsFilterDue: "Due",
          progressDefaultDecksEmpty: "No deck progress yet",
          progressDeckNotDaily: "Not in daily study",
        }}
      />,
    );
    for (const row of [
      findAncestorByClassName(chart.getByText("Default Deck Progress"), "flex-row"),
      findAncestorByClassName(chart.getByText("Retention"), "justify-between"),
      findAncestorByClassName(chart.getByText("Due"), "flex-wrap"),
    ]) {
      expect(getStyleValue(row, "direction")).toBe("ltr");
      expect(getStyleValue(row, "flexDirection")).toBe("row-reverse");
    }
    expect(chart.getByText(`Total Cards: ${toArabicNumber(7)}`)).toBeTruthy();
    expect(chart.getByText(`\u2066${toArabicNumber(7)} / ${toArabicNumber(7)}\u2069`)).toBeTruthy();

    const idView = render(<ProfileIdentity displayName="مستخدم" username="qa_user" isDark={false} isRTL />);
    expect(getStyleValue(idView.getByText("\u2066@qa_user\u2069"), "textAlign")).toBe("right");
  });
});
