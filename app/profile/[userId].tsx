import { lazy, Suspense } from "react";
import { useLocalSearchParams } from "expo-router";
import { DatabaseErrorState } from "@/components/ui/DatabaseErrorState";
import { LoadingScreen } from "@/components/LoadingScreen";
import { useDatabaseStatus } from "@/lib/database/provider";
import { strings } from "@/lib/i18n/strings";
import { getStartupLanguage } from "@/lib/i18n/startup-language";

const LazyProfileModalContent = lazy(() =>
  import("@/components/profile/ProfileModalContent").then((mod) => ({ default: mod.ProfileModalContent })),
);

export default function PublicProfileScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const { isReady, progress, error } = useDatabaseStatus();

  if (error) return <RouteDatabaseError message={error} />;
  if (!isReady) return <LoadingScreen progress={progress} />;

  return (
    <Suspense fallback={<LoadingScreen progress={null} />}>
      <LazyProfileModalContent userId={typeof userId === "string" ? userId : undefined} />
    </Suspense>
  );
}

function RouteDatabaseError({ message }: { message: string }) {
  const uiLanguage = getStartupLanguage();
  const s = strings[uiLanguage];

  return <DatabaseErrorState title={s.databaseError} message={message} variant="profile" />;
}
