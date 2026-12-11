import { readerContent } from "@/modules/hafiz-reader-content";

export const classicInstalled = () => readerContent.isClassicInstalled();

const CLASSIC_PAGE_COUNT = 604;
const CLASSIC_DOWNLOAD_CONCURRENCY = 6;

export async function downloadClassic(progress: (pages: number) => void): Promise<void> {
  // Sliding-window worker pool avoids head-of-line blocking across pages. On failure, in-flight
  // requests settle before throwing, and verified pages stay on disk for resume.
  let nextPage = 1;
  let completed = 0;
  let failed = false;
  let firstError: unknown = null;

  await Promise.all(
    Array.from({ length: CLASSIC_DOWNLOAD_CONCURRENCY }, async () => {
      while (!failed) {
        const page = nextPage;
        if (page > CLASSIC_PAGE_COUNT) return;
        nextPage += 1;
        try {
          await readerContent.downloadClassicPage(page);
          completed += 1;
          progress(completed);
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
          return;
        }
      }
    }),
  );
  if (failed) throw firstError;
  await readerContent.finishClassicInstall();
}
