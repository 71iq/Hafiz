import React, { lazy, Suspense } from "react";
import type { AppDatabase } from "@/lib/database/types";
import type { SmartDeckId } from "@/lib/fsrs/smart-decks";
import type { ExcuseReason, HabitPause } from "@/lib/habit/types";
import type { UIStrings } from "@/lib/i18n/strings";
import type { UILanguage } from "@/lib/settings/context";
import { DeckReviewSettingsSheet } from "@/components/flashcards/DeckReviewSettingsSheet";
import { DeckCardsSheet } from "@/components/flashcards/DeckCardsSheet";
import { SmartDeckFilterSheet } from "@/components/flashcards/SmartDeckFilterSheet";
import { HabitBreakSheet } from "@/components/habit/HabitBreakSheet";
import { LinksSheet } from "@/components/habit/LinksSheet";
import { OffAppToast } from "@/components/habit/OffAppToast";
import { Toast } from "@/components/ui/Toast";

const LazySearchCommand = lazy(() =>
  import("@/components/SearchCommand").then((mod) => ({ default: mod.SearchCommand })),
);

export function HomeModals({
  db,
  uiLanguage,
  isDark,
  s,
  showSearch,
  searchQuery,
  onCloseSearch,
  filterDeckId,
  onCloseFilter,
  reviewSettingsTarget,
  onCloseReviewSettings,
  deckCardsTarget,
  onCloseDeckCards,
  habitBreakOpen,
  onCloseHabitBreak,
  pause,
  breakReason,
  offApp,
  linksStart,
  onCloseLinks,
  onSignIn,
  toast,
  onDismissToast,
  onSavedWithNotice,
  onReloadData,
}: {
  db: AppDatabase;
  uiLanguage: UILanguage;
  isDark: boolean;
  s: UIStrings;
  showSearch: boolean;
  searchQuery: string;
  onCloseSearch: () => void;
  filterDeckId: SmartDeckId | null;
  onCloseFilter: () => void;
  reviewSettingsTarget: { id: string; title: string } | null;
  onCloseReviewSettings: () => void;
  deckCardsTarget: { id: string; title: string } | null;
  onCloseDeckCards: () => void;
  habitBreakOpen: boolean;
  onCloseHabitBreak: () => void;
  pause: HabitPause | null;
  breakReason: ExcuseReason | undefined;
  offApp: {
    today: string | null;
    yesterday: string | null;
    onPress: (target: "today" | "yesterday") => void;
  } | null;
  linksStart: "buddy" | "teacher" | null;
  onCloseLinks: () => void;
  onSignIn: () => void;
  toast: string | null;
  onDismissToast: () => void;
  onSavedWithNotice: (notice: string) => void;
  onReloadData: () => void;
}) {
  return (
    <>
      {showSearch ? (
        <Suspense fallback={null}>
          <LazySearchCommand visible={showSearch} initialQuery={searchQuery} onClose={onCloseSearch} />
        </Suspense>
      ) : null}

      <SmartDeckFilterSheet
        visible={!!filterDeckId}
        deckId={filterDeckId}
        onClose={onCloseFilter}
        onSaved={onSavedWithNotice}
      />

      <DeckReviewSettingsSheet
        visible={!!reviewSettingsTarget}
        deckId={reviewSettingsTarget?.id ?? null}
        deckTitle={reviewSettingsTarget?.title ?? ""}
        onClose={onCloseReviewSettings}
        onSaved={onSavedWithNotice}
      />

      <DeckCardsSheet
        visible={!!deckCardsTarget}
        deckId={deckCardsTarget?.id ?? null}
        deckTitle={deckCardsTarget?.title ?? ""}
        onClose={onCloseDeckCards}
        onChanged={onReloadData}
      />

      <HabitBreakSheet
        open={habitBreakOpen}
        onClose={onCloseHabitBreak}
        db={db}
        pause={pause}
        language={uiLanguage}
        isDark={isDark}
        s={s}
        initialReason={breakReason}
        offApp={offApp}
      />

      <LinksSheet
        open={linksStart !== null}
        onClose={onCloseLinks}
        db={db}
        language={uiLanguage}
        start={linksStart}
        onSignIn={onSignIn}
      />

      {toast && <Toast message={toast} onDismiss={onDismissToast} />}
      <OffAppToast language={uiLanguage} />
    </>
  );
}
