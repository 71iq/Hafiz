import { Platform } from "react-native";
import type { Session } from "@supabase/supabase-js";
import appConfig from "@/app.json";
import { observeAuthSession } from "@/lib/auth/commands";
import { getQfOAuthRedirectUri, QF_APP_CALLBACK_PATH } from "@/lib/quran-foundation/oauth-redirect";
import { captureQfRequestOwner } from "@/lib/quran-foundation/request-owner";
import {
  readQfBookmarkAcknowledgement,
  readQfBookmarkRow,
  readQfNoteAcknowledgement,
  readQfNoteRow,
  requireQfDeleteAcknowledgement,
} from "@/lib/quran-foundation/user-payloads";
import { makeSession, sameSessionRefresh } from "../jest/auth";
import { readSource } from "../jest/source-contract";

describe("Quran Foundation OAuth callbacks", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
  });

  it.each(["https://hafizquran.app", "https://staging.hafizquran.app"])(
    "returns to initiating web origin %s",
    (origin) => {
      jest.replaceProperty(Platform, "OS", "web");
      Object.defineProperty(globalThis, "location", { value: { origin }, configurable: true });
      expect(getQfOAuthRedirectUri()).toBe(`${origin}/auth/qf-callback`);
    },
  );

  it.each(["ios", "android"] as const)("uses the app's own callback on %s", (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    Object.defineProperty(globalThis, "location", { value: { origin: "https://staging.hafizquran.app" }, configurable: true });
    expect(getQfOAuthRedirectUri()).toBe("https://hafizquran.app/auth/qf-app-callback");
  });

  it("claims only the app's callback as an Android App Link, never the website's", () => {
    const paths = appConfig.expo.android.intentFilters.flatMap((filter) =>
      filter.data.map((data: { path?: string; pathPrefix?: string }) => data.path ?? data.pathPrefix),
    );
    expect(paths).toEqual([QF_APP_CALLBACK_PATH]);
    const manifest = readSource("android/app/src/main/AndroidManifest.xml");
    const manifestPaths = [...manifest.matchAll(/android:host="hafizquran\.app" android:(path\w*)="([^"]*)"/g)];
    expect(manifestPaths.map(([, attribute, value]) => [attribute, value])).toEqual([["path", QF_APP_CALLBACK_PATH]]);
  });
});

describe("Quran Foundation request owner", () => {
  let state: { user: Session["user"] | null; session: Session | null };
  const getState = () => state;
  const readSession = jest.fn();
  const publish = (next: Session | null) => {
    state = { user: next?.user ?? null, session: next };
    observeAuthSession(next);
  };

  beforeEach(() => {
    observeAuthSession(null);
    publish(makeSession(1, 0));
    readSession.mockReset().mockImplementation(async () => ({ data: { session: state.session }, error: null }));
  });
  afterEach(() => publish(null));

  it("captures current session, supports matching refresh, and retires after A-B-A", async () => {
    const owner = captureQfRequestOwner({ getState, readSession });
    expect(owner?.isCurrent()).toBe(true);
    await expect(owner?.getAccessToken()).resolves.toBe(state.session?.access_token);

    const sourceSession = state.session!;
    const refreshed = sameSessionRefresh(sourceSession);
    publish(refreshed);
    const refreshedOwner = captureQfRequestOwner({ getState, readSession, sourceSession });
    await expect(refreshedOwner?.getAccessToken()).resolves.toBe(refreshed.access_token);
    expect(refreshedOwner?.isCurrent()).toBe(true);

    readSession.mockClear();
    publish(makeSession(2, 0));
    publish(sourceSession);
    expect(refreshedOwner?.isCurrent()).toBe(false);
    await expect(refreshedOwner?.getAccessToken()).rejects.toThrow("account changed");
    expect(readSession).not.toHaveBeenCalled();
  });

  it.each([
    { label: "explicit null", sourceSession: null },
    { label: "unidentified", sourceSession: { ...makeSession(1, 0), access_token: "unidentified" } },
    { label: "foreign account", sourceSession: makeSession(2, 0) },
    { label: "same user new session", sourceSession: makeSession(1, 2) },
  ])("does not replace a $label source with the current account", ({ sourceSession }) => {
    expect(captureQfRequestOwner({ getState, readSession, sourceSession })).toBeNull();
    expect(readSession).not.toHaveBeenCalled();
  });

  it("rejects mismatched current session or missing current user for explicit source", () => {
    const sourceSession = makeSession(1, 0);
    state.session = makeSession(2, 0);
    expect(captureQfRequestOwner({ getState, readSession, sourceSession })).toBeNull();
    state.session = sourceSession;
    state.user = null;
    expect(captureQfRequestOwner({ getState, readSession, sourceSession })).toBeNull();
    expect(readSession).not.toHaveBeenCalled();
  });
});

describe("Quran Foundation write & row payload validation", () => {
  const OLD = "2000-01-01T00:00:00.000Z";
  const bookmark = {
    id: "opaque bookmark",
    type: "ayah",
    surah: 2,
    ayah: 255,
    createdAt: OLD,
    isInDefaultCollection: false,
    collectionsCount: 0,
  };
  const note = { id: "opaque note", body: "synthetic note", ranges: ["2:255-2:255"], createdAt: OLD, updatedAt: OLD };

  it("accepts valid bookmark/note/delete acknowledgements and copies standalone rows safely", () => {
    expect(readQfBookmarkAcknowledgement({ ok: true, bookmark }, { surah: 2, ayah: 255 })).toEqual(bookmark);
    expect(readQfNoteAcknowledgement({ ok: true, note: { ...note, body: "x", ranges: [] } }, note.id)).toEqual({
      ...note,
      body: "x",
      ranges: [],
    });
    expect(() => requireQfDeleteAcknowledgement({ ok: true, deleted: true })).not.toThrow();

    const bmInput = { ...bookmark, id: " opaque bookmark " };
    const bmOut = readQfBookmarkRow(bmInput);
    expect(bmOut).toEqual(bmInput);
    expect(bmOut).not.toBe(bmInput);

    const noteInput = { ...note, id: " opaque note ", body: "x", ranges: ["unsupported range"], createdAt: "opaque time" };
    const noteOut = readQfNoteRow(noteInput);
    expect(noteOut).toEqual(noteInput);
    expect(noteOut).not.toBe(noteInput);
    expect(noteOut.ranges).not.toBe(noteInput.ranges);
    noteInput.ranges[0] = "changed";
    expect(noteOut.ranges).toEqual(["unsupported range"]);
    expect(readQfNoteRow({ ...note, body: "x", ranges: [] })).toEqual({ ...note, body: "x", ranges: [] });
  });

  it("rejects malformed bookmark, note, delete, and standalone row payloads", () => {
    for (const [field, value] of [
      ["id", " "],
      ["type", "page"],
      ["surah", "2"],
      ["surah", 3],
      ["ayah", 256],
      ["createdAt", null],
      ["isInDefaultCollection", "false"],
      ["collectionsCount", -1],
      ["collectionsCount", 0.5],
      ["collectionsCount", Infinity],
    ] as const) {
      expect(() =>
        readQfBookmarkAcknowledgement({ ok: true, bookmark: { ...bookmark, [field]: value } }, bookmark),
      ).toThrow("Incomplete Quran Foundation bookmark");
    }
    for (const env of [null, [], {}, { ok: true, status: "connected" }, { ok: true, bookmark: null }, { ok: false, bookmark }])
      expect(() => readQfBookmarkAcknowledgement(env, bookmark)).toThrow("Incomplete Quran Foundation bookmark");
    for (const row of [null, { ...bookmark, id: 42 }])
      expect(() => readQfBookmarkRow(row)).toThrow("Incomplete Quran Foundation bookmark");

    for (const [field, value] of [
      ["id", ""],
      ["body", " "],
      ["body", 1],
      ["createdAt", ""],
      ["updatedAt", null],
      ["ranges", null],
      ["ranges", ["2:255-2:255", 7]],
      ["ranges", new Array(1)],
    ] as const) {
      expect(() => readQfNoteAcknowledgement({ ok: true, note: { ...note, [field]: value } })).toThrow(
        "Incomplete Quran Foundation note",
      );
    }
    expect(() => readQfNoteAcknowledgement({ ok: true, note }, "different note")).toThrow(
      "Incomplete Quran Foundation note",
    );
    for (const env of [null, [], {}, { ok: true, status: "connected" }, { ok: true, note: null }, { ok: false, note }])
      expect(() => readQfNoteAcknowledgement(env)).toThrow("Incomplete Quran Foundation note");
    for (const row of [null, { ...note, id: 42 }, { ...note, ranges: new Array(1) }])
      expect(() => readQfNoteRow(row)).toThrow("Incomplete Quran Foundation note");

    for (const del of [null, [], {}, { ok: true }, { ok: true, deleted: false }, { ok: true, deleted: 1 }, { ok: false, deleted: true }, { ok: true, status: "connected" }])
      expect(() => requireQfDeleteAcknowledgement(del)).toThrow("Incomplete Quran Foundation delete");
  });
});
