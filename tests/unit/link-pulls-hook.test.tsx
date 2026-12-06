import { renderHook, waitFor } from "@testing-library/react-native";
import { useLinkPulls } from "@/lib/engagement/use-link-pulls";
import { emitSyncCompleted, emitSyncPulled } from "@/lib/sync/events";

/**
 * GR1-04 two-person run: after a reload in which sync moved no rows, the link pull that posts the
 * device's days never ran, because it waited for a sync-completed event that only a run moving rows
 * sends. Amina had kept today before Bilal joined, and Bilal never saw it. The hook now pulls after
 * every finished sync run, and links-load still posts only once the run's copy is current.
 */
const mockRefresh = jest.fn();
jest.mock("@/lib/engagement/links-load", () => ({
  refreshLinks: (...args: unknown[]) => mockRefresh(...args),
}));
jest.mock("@/lib/database/provider", () => ({ useDatabaseStatus: () => ({ db: { fixture: true }, isReady: true }) }));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: "user-1" } }),
}));
jest.mock("@/lib/engagement/background-task", () => ({ ensureEngagementBackgroundTask: jest.fn(async () => {}) }));

beforeEach(() => {
  mockRefresh.mockReset().mockResolvedValue({ links: [] });
});

it("pulls once at start, then again after a sync run that moved nothing", async () => {
  renderHook(() => useLinkPulls());
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
  expect(mockRefresh.mock.calls[0]![1]).toEqual({ force: true });

  emitSyncPulled();
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2));
  expect(mockRefresh.mock.calls[1]![1]).toEqual({ force: false });
});

it("does not pull twice for one run that moved rows", async () => {
  renderHook(() => useLinkPulls());
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
  // useSync sends both for a run that moved rows; the hook listens to one of them.
  emitSyncPulled();
  emitSyncCompleted({ pushed: 1, pulled: 0 });
  await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mockRefresh).toHaveBeenCalledTimes(2);
});
