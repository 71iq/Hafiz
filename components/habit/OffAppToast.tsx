import { useSyncExternalStore } from "react";
import { Toast } from "@/components/ui/Toast";
import { renderCopy } from "@/lib/engagement/copy";
import { OFF_APP_UNDO_MS } from "@/lib/habit/off-app";
import { offAppQueue } from "@/lib/habit/off-app-queue";

/**
 * D-16: "Added. It counts like any wird day." with Undo, for as long as an off-app entry waits to be
 * written. Undo drops the entry; when the toast ends the queue writes it.
 */
export function OffAppToast({ language }: { language: "en" | "ar" }) {
  const pending = useSyncExternalStore(offAppQueue.subscribe, offAppQueue.pending, offAppQueue.pending);
  if (!pending) return null;
  const message = renderCopy("home.offapp.done", {}, { language }) ?? "";
  const undo = renderCopy("home.offapp.undo", {}, { language }) ?? "";
  return (
    <Toast
      key={pending.id}
      message={message}
      duration={OFF_APP_UNDO_MS}
      onDismiss={() => undefined}
      action={{ label: undo, onPress: () => offAppQueue.undo(pending.id) }}
      dir={language === "ar" ? "rtl" : "ltr"}
    />
  );
}
