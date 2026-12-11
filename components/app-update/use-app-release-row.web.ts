import { Linking } from "react-native";
import { Download, Smartphone, type LucideIcon } from "lucide-react-native";
import { interpolate, useStrings } from "@/lib/i18n/useStrings";
import { installedAppVersion, useWebRevision } from "@/lib/app-update/build-info";

const ANDROID_LATEST_APK_URL = "https://hafizquran.app/downloads/android/hafiz.apk";

export type AppReleaseRow = { key: string; icon: LucideIcon; title: string; description: string; onPress?: () => void };

/** Web Settings > About app rows: exported web version/revision and Android APK download link. */
export function useAppReleaseRows(): AppReleaseRow[] {
  const s = useStrings();
  const revision = useWebRevision();
  const version = installedAppVersion();

  const rows: AppReleaseRow[] = [];
  if (version) {
    rows.push({
      key: "web-version",
      icon: Smartphone,
      title: interpolate(s.aboutVersion, { version }),
      description: revision ? interpolate(s.aboutWebRevision, { revision }) : s.appName,
    });
  }
  rows.push({
    key: "apk",
    icon: Download,
    title: s.appDownloadTitle,
    description: s.appDownloadSubtitle,
    onPress: () => void Linking.openURL(ANDROID_LATEST_APK_URL).catch(() => {}),
  });
  return rows;
}
