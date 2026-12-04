import {
  backgroundIntervalMinutes,
  DAILY_INTERVAL_MINUTES,
  ENGAGEMENT_TASK,
  LINKED_INTERVAL_MINUTES,
  runEngagementBackgroundWork,
  type BackgroundSteps,
} from "@/lib/engagement/background";
import {
  acquireEngagementLock,
  ENGAGEMENT_LOCK_TTL_MS,
  lockOwner,
  releaseEngagementLock,
  WEB_ENGAGEMENT_LOCK,
  withEngagementLockWaiting,
  type WebLockManager,
} from "@/lib/engagement/lock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { readFileSync } from "fs";
import { join } from "path";

const NOW = new Date("2026-11-29T10:00:00.000Z");

/** A clock the waiting loop moves forward, so the 2-minute takeover needs no real wait. */
function steppingClock(start: Date) {
  let at = start.getTime();
  return {
    now: () => new Date(at),
    sleep: async (ms: number) => {
      at += ms;
    },
  };
}

describe("the periodic work's interval and name (3.13, D-19)", () => {
  it("asks for 24 hours, or 2 hours while a link exists", () => {
    expect(backgroundIntervalMinutes(0)).toBe(DAILY_INTERVAL_MINUTES);
    expect(DAILY_INTERVAL_MINUTES).toBe(1440);
    expect(backgroundIntervalMinutes(1)).toBe(LINKED_INTERVAL_MINUTES);
    expect(LINKED_INTERVAL_MINUTES).toBe(120);
  });

  it("registers natively with the same task name and daily interval JavaScript uses", () => {
    const kotlin = readFileSync(
      join(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/EngagementWork.kt"),
      "utf8",
    );
    expect(kotlin).toContain(`const val TASK_NAME = "${ENGAGEMENT_TASK}"`);
    expect(kotlin).toContain("DAILY_INTERVAL_MINUTES = 24 * 60");
    const app = readFileSync(join(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/MainApplication.kt"), "utf8");
    expect(app).toMatch(/onApplicationCreate\(this\)\s*\n\s*\/\/[^\n]*\n\s*EngagementWork\.ensureRegistered\(this\)/);
  });

  it("defines the task in the entry module before Expo Router loads", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as { main: string };
    expect(pkg.main).toBe("index.ts");
    const entry = readFileSync(join(__dirname, "../../index.ts"), "utf8");
    const task = entry.indexOf('import "./lib/engagement/background-task"');
    const router = entry.indexOf('import "expo-router/entry"');
    expect(task).toBeGreaterThanOrEqual(0);
    expect(router).toBeGreaterThan(task);
  });
});

describe("the replan lock shared by foreground replans and the periodic work (3.13)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("makes a foreground replan wait while the periodic work holds the lock, then run", async () => {
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(true);
    const clock = steppingClock(NOW);
    let polls = 0;
    const order: string[] = [];
    const waiting = withEngagementLockWaiting(
      store.db,
      "foreground:here",
      async () => {
        order.push("foreground");
        return "planned";
      },
      {
        clock: clock.now,
        sleep: async (ms) => {
          polls += 1;
          await clock.sleep(ms);
          if (polls === 3) {
            order.push("background done");
            await releaseEngagementLock(store.db, "background:other");
          }
        },
      },
    );
    expect(await waiting).toBe("planned");
    expect(order).toEqual(["background done", "foreground"]);
    // The foreground released it again.
    expect(await acquireEngagementLock(store.db, "background:other", clock.now())).toBe(true);
  });

  it("takes the lock over from a holder that died, after its 2 minutes", async () => {
    expect(await acquireEngagementLock(store.db, "background:killed", NOW)).toBe(true);
    const clock = steppingClock(NOW);
    const work = jest.fn(async () => {
      const row = store.sql.prepare("SELECT owner FROM engagement_lock").get() as { owner: string };
      return row.owner;
    });
    expect(await withEngagementLockWaiting(store.db, "foreground:here", work, { clock: clock.now, sleep: clock.sleep })).toBe(
      "foreground:here",
    );
    expect(clock.now().getTime() - NOW.getTime()).toBeGreaterThan(ENGAGEMENT_LOCK_TTL_MS);
    expect(clock.now().getTime() - NOW.getTime()).toBeLessThan(ENGAGEMENT_LOCK_TTL_MS + 1_000);
  });

  it("lets two calls of one owner share the hold, released only when the last ends", async () => {
    let releaseFirst!: () => void;
    const first = withEngagementLockWaiting(store.db, "foreground:here", () => new Promise<void>((resolve) => (releaseFirst = resolve)));
    // Let the first take the lock.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    let releaseSecond!: () => void;
    const second = withEngagementLockWaiting(store.db, "foreground:here", () => new Promise<void>((resolve) => (releaseSecond = resolve)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    await first;
    // The second still runs, so another owner is still kept out.
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(false);
    releaseSecond();
    await second;
    expect(await acquireEngagementLock(store.db, "background:other", NOW)).toBe(true);
  });

  describe("on web, a Web Lock the browser frees when the page goes (GR1-02)", () => {
    // Node 24 has the browser's Web Locks API; each test's holders end before the test does.
    const locks = (globalThis as unknown as { navigator: { locks: WebLockManager } }).navigator.locks;

    it("runs a reloaded page's replan at once, though the old page's lock row is still there", async () => {
      // The page that reloaded mid-replan left its row; its Web Lock went with the page.
      expect(await acquireEngagementLock(store.db, "foreground:reloaded", NOW)).toBe(true);
      const clock = steppingClock(NOW);
      const sleep = jest.fn(clock.sleep);
      for (let reload = 0; reload < 4; reload += 1) {
        const work = jest.fn(async () => "uploaded");
        expect(
          await withEngagementLockWaiting(store.db, `foreground:page${reload}`, work, {
            clock: clock.now,
            sleep,
            webLocks: locks,
          }),
        ).toBe("uploaded");
        expect(work).toHaveBeenCalledTimes(1);
      }
      // No polling and no wait for the row's 2-minute takeover.
      expect(sleep).not.toHaveBeenCalled();
      expect(clock.now().getTime()).toBe(NOW.getTime());
    });

    it("keeps two tabs' replans from running at once", async () => {
      const order: string[] = [];
      let finishFirst!: () => void;
      const first = withEngagementLockWaiting(
        store.db,
        "foreground:tab1",
        async () => {
          order.push("tab1 start");
          await new Promise<void>((resolve) => (finishFirst = resolve));
          order.push("tab1 end");
        },
        { webLocks: locks },
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = withEngagementLockWaiting(store.db, "foreground:tab2", async () => void order.push("tab2"), {
        webLocks: locks,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(order).toEqual(["tab1 start"]);
      finishFirst();
      await Promise.all([first, second]);
      expect(order).toEqual(["tab1 start", "tab1 end", "tab2"]);
    });

    it("runs anyway once a holder that never finishes has had the row's 2 minutes", async () => {
      let finishHung!: () => void;
      const hung = locks.request(WEB_ENGAGEMENT_LOCK, {}, () => new Promise<void>((resolve) => (finishHung = resolve)));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const work = jest.fn(async () => "planned");
      expect(
        await withEngagementLockWaiting(store.db, "foreground:here", work, { webLocks: locks, timeoutMs: 20 }),
      ).toBe("planned");
      finishHung();
      await hung;
    });
  });

  it("gives each runtime its own owner names", () => {
    expect(lockOwner("foreground")).toMatch(/^foreground:/);
    expect(lockOwner("background")).toMatch(/^background:/);
    expect(lockOwner("foreground").slice("foreground:".length)).toBe(lockOwner("background").slice("background:".length));
  });
});

describe("one periodic run (3.13)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  const recordingSteps = (order: string[], failing: keyof BackgroundSteps | null = null): BackgroundSteps => {
    const step = (name: keyof BackgroundSteps) => async () => {
      // Every step runs while the run holds the lock.
      expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(false);
      order.push(name);
      if (name === failing) throw new Error(`${name} failed`);
    };
    return {
      pull: step("pull"),
      settle: step("settle"),
      links: step("links"),
      study: step("study"),
      copyPacks: step("copyPacks"),
      replan: step("replan"),
      publishWidget: step("publishWidget"),
      prune: step("prune"),
    };
  };

  it("pulls, settles, posts and pulls links, checks copy packs, replans, publishes the widget and prunes, in that order, under the lock", async () => {
    const order: string[] = [];
    const run = await runEngagementBackgroundWork(store.db, recordingSteps(order), { owner: "background:here", clock: () => NOW });
    expect(run).toEqual({ outcome: "done", failed: [] });
    expect(order).toEqual(["pull", "settle", "links", "study", "copyPacks", "replan", "publishWidget", "prune"]);
    expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(true);
  });

  it("keeps going after a failed pull, so offline work still rebuilds the plan and the widget", async () => {
    const order: string[] = [];
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = await runEngagementBackgroundWork(store.db, recordingSteps(order, "pull"), { owner: "background:here", clock: () => NOW });
    warn.mockRestore();
    expect(run).toEqual({ outcome: "done", failed: ["pull"] });
    expect(order).toEqual(["pull", "settle", "links", "study", "copyPacks", "replan", "publishWidget", "prune"]);
  });

  it("does nothing while a foreground replan holds the lock", async () => {
    expect(await acquireEngagementLock(store.db, "foreground:here", NOW)).toBe(true);
    const order: string[] = [];
    const run = await runEngagementBackgroundWork(store.db, recordingSteps(order), { owner: "background:here", clock: () => NOW });
    expect(run).toEqual({ outcome: "busy" });
    expect(order).toEqual([]);
  });
});
