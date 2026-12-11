import React from "react";
import { Linking, Platform } from "react-native";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppReleaseCard } from "@/components/app-update/AppReleaseCard";
import { AppUpdateHost } from "@/components/app-update/AppUpdateHost";
import { useAppReleaseRows } from "@/components/app-update/use-app-release-row";
import { accountSyncSummary, lastSyncedLabel } from "@/components/settings/AccountSyncCard";
import { logoutConfirmMessage } from "@/components/settings/LogoutConfirmDialog";
import { parseWebRevision, resetWebRevision } from "@/lib/app-update/build-info";
import {
  IDLE_PHASE,
  downloadOutcome,
  downloadPercent,
  expectedApkSize,
  isUnmeteredWifi,
  nextUpdatePhase,
  planUpdateFiles,
  shouldAutoDownload,
  updateView,
  type DownloadResponse,
  type NetworkSnapshot,
  type UpdatePhase,
} from "@/lib/app-update/download-plan";
import { buildIssueReportUrl, ISSUE_COMPOSER_URL } from "@/lib/app-update/issue-report";
import {
  ANDROID_LATEST_APK_URL,
  ANDROID_RELEASE_MANIFEST_URL,
  fetchAndroidRelease,
  newerAndroidRelease,
  parseAndroidRelease,
  type AndroidRelease,
} from "@/lib/app-update/release";
import { BUNDLED_RELEASE_NOTES, MAX_RELEASE_NOTE_BULLETS, releaseNotesFor } from "@/lib/app-update/release-notes";
import {
  confirmMeteredDownload,
  dismissInstallPrompt,
  installUpdate,
  maybeAutoDownload,
  requestUpdateDownload,
  resetUpdateController,
  restoreUpdateFiles,
  retryUpdate,
  setUpdateReadyNotice,
  startUpdateDownload,
} from "@/lib/app-update/update-controller";
import { dispatchUpdateEvent, getUpdateState, setUpdateState } from "@/lib/app-update/update-store";
import { resetAndroidReleaseCheck } from "@/lib/app-update/use-android-update";
import { strings } from "@/lib/i18n/strings";
import { deferred } from "../jest/async";
import { makeSettings, type MockSettings } from "../jest/settings";

const mockApplication = {
  applicationId: "com.anonymous.hafiz",
  nativeBuildVersion: "3",
  nativeApplicationVersion: "1.0.2",
};
jest.mock("expo-application", () => ({
  get applicationId() { return mockApplication.applicationId; },
  get nativeBuildVersion() { return mockApplication.nativeBuildVersion; },
  get nativeApplicationVersion() { return mockApplication.nativeApplicationVersion; },
}));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { version: "1.0.1" } } }));

let mockSettings: MockSettings;
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => mockSettings,
}));

type FakeFile = { size: number; sha256?: string; text?: string };
type FakeDownload = {
  url: string;
  name: string;
  resumeFrom: number;
  onProgress: (received: number, total: number | null) => void;
  resolve: (response: DownloadResponse | null) => void;
  reject: (error: Error) => void;
  pause: jest.Mock;
};

const WIFI: NetworkSnapshot = { type: "wifi", isConnected: true, isConnectionExpensive: false };
const CELLULAR: NetworkSnapshot = { type: "cellular", isConnected: true, isConnectionExpensive: true };
const MD5 = "0123456789abcdef0123456789abcdef";
const baseRelease: AndroidRelease = {
  versionCode: 4,
  versionName: "1.0.3",
  apk: "/downloads/android/hafiz-1.0.3-4.apk",
  sha256: "a".repeat(64),
};
const fullRelease: AndroidRelease = { ...baseRelease, size: 1000, md5: MD5 };
const APK_URL = "https://hafizquran.app/downloads/android/hafiz-1.0.3-4.apk";

const mockFiles = new Map<string, FakeFile>();
const mockDownloads: FakeDownload[] = [];
const mockNetworkListeners = new Set<(network: NetworkSnapshot) => void>();
let mockNetwork: NetworkSnapshot | null = WIFI;

const controllerPlatform = {
  supported: true,
  listFiles: jest.fn(async () => [...mockFiles].map(([name, file]) => ({ name, size: file.size }))),
  deleteFile: jest.fn(async (name: string) => void mockFiles.delete(name)),
  fileSize: jest.fn(async (name: string) => mockFiles.get(name)?.size ?? null),
  sha256: jest.fn(async (name: string) => {
    const digest = mockFiles.get(name)?.sha256;
    if (!digest) throw new Error("Unreadable file");
    return digest;
  }),
  readText: jest.fn(async (name: string) => mockFiles.get(name)?.text ?? ""),
  writeText: jest.fn(async (name: string, text: string) => void mockFiles.set(name, { size: text.length, text })),
  moveFile: jest.fn(async (from: string, to: string) => {
    mockFiles.set(to, mockFiles.get(from)!);
    mockFiles.delete(from);
  }),
  download: jest.fn((url: string, name: string, resumeFrom: number, onProgress: (received: number, total: number | null) => void) => {
    const d = deferred<DownloadResponse | null>();
    const pause = jest.fn(async () => d.resolve(null));
    mockDownloads.push({ url, name, resumeFrom, onProgress, resolve: d.resolve, reject: d.reject, pause });
    return { result: d.promise, pause };
  }),
  launchInstaller: jest.fn(async () => undefined),
  getNetwork: jest.fn(async () => mockNetwork),
  subscribeNetwork: jest.fn((listener: (network: NetworkSnapshot) => void) => {
    mockNetworkListeners.add(listener);
    return () => void mockNetworkListeners.delete(listener);
  }),
  isAppInBackground: jest.fn(() => false),
  notifyUpdateReady: jest.fn(async () => undefined),
};

const uiPlatform = {
  supported: true,
  listFiles: jest.fn(async () => []),
  deleteFile: jest.fn(async () => undefined),
  fileSize: jest.fn(async (name: string) => (name.endsWith(".apk") ? 1000 : null)),
  sha256: jest.fn(async () => baseRelease.sha256),
  readText: jest.fn(async () => ""),
  writeText: jest.fn(async () => undefined),
  moveFile: jest.fn(async () => undefined),
  download: jest.fn(() => ({ result: new Promise<DownloadResponse | null>(() => undefined), pause: jest.fn(async () => undefined) })),
  launchInstaller: jest.fn(async () => undefined),
  getNetwork: jest.fn(async () => WIFI),
  subscribeNetwork: jest.fn(() => () => undefined),
  isAppInBackground: jest.fn(() => false),
  notifyUpdateReady: jest.fn(async () => undefined),
};

let mockActivePlatform: typeof controllerPlatform | typeof uiPlatform = controllerPlatform;
jest.mock("@/lib/app-update/update-platform", () => ({
  get appUpdatePlatform() { return mockActivePlatform; },
}));

const originalOS = Platform.OS;
const originalFetch = global.fetch;

beforeEach(() => {
  mockSettings = makeSettings({ uiLanguage: "en", autoDownloadUpdates: false });
  mockApplication.applicationId = "com.anonymous.hafiz";
  mockApplication.nativeBuildVersion = "3";
  mockApplication.nativeApplicationVersion = "1.0.2";
});
afterEach(() => {
  cleanup();
  Platform.OS = originalOS;
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe("release manifest and download plan", () => {
  it("validates release manifests, integrity fields, and strictly newer version codes", async () => {
    expect(parseAndroidRelease(baseRelease)).toEqual(baseRelease);
    expect(parseAndroidRelease(fullRelease)).toEqual(fullRelease);
    for (const bad of [
      { ...baseRelease, apk: "https://evil.example/hafiz.apk" },
      { ...baseRelease, apk: "/downloads/android/../x.apk" },
      { ...baseRelease, apk: "/downloads/android/..apk" },
      { ...baseRelease, sha256: "xyz" },
      { ...baseRelease, versionCode: 1.5 },
      { ...baseRelease, size: 0 },
      { ...baseRelease, size: 1.5 },
      { ...baseRelease, md5: "ABC" },
      { ...baseRelease, md5: "0".repeat(31) },
    ]) {
      expect(() => parseAndroidRelease(bad)).toThrow();
    }
    expect(newerAndroidRelease(baseRelease, 3)).toEqual(baseRelease);
    expect(newerAndroidRelease(baseRelease, 4)).toBeNull();
    expect(newerAndroidRelease(baseRelease, 5)).toBeNull();
    expect(newerAndroidRelease(baseRelease, null)).toBeNull();

    // Oversized release manifest is rejected before parsing
    await expect(
      fetchAndroidRelease((async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-length": String(70_000) }),
        text: async () => "x".repeat(70_000),
      })) as unknown as typeof fetch),
    ).rejects.toThrow("Release manifest exceeds maximum size");
  });

  it("transitions update phases, computes percent, and derives update view", () => {
    const downloading = nextUpdatePhase(IDLE_PHASE, { type: "start", release: baseRelease, received: 0, total: 1000 });
    expect(downloading).toEqual({ status: "downloading", release: baseRelease, received: 0, total: 1000 });
    expect(nextUpdatePhase(downloading, { type: "start", release: fullRelease, received: 5, total: 5 })).toBe(downloading);
    const progressed = nextUpdatePhase(downloading, { type: "progress", received: 500, total: 1000 });
    expect(progressed).toEqual({ status: "downloading", release: baseRelease, received: 500, total: 1000 });
    expect(nextUpdatePhase(progressed, { type: "progress", received: 500, total: 1000 })).toBe(progressed);
    const ready = nextUpdatePhase(progressed, { type: "verified", release: baseRelease });
    expect(ready).toEqual({ status: "ready", release: baseRelease });

    const indeterminate: UpdatePhase = { status: "downloading", release: baseRelease, received: 1, total: null };
    expect(nextUpdatePhase(indeterminate, { type: "paused" })).toBe(IDLE_PHASE);
    expect(nextUpdatePhase(ready, { type: "paused" })).toBe(ready);
    expect(nextUpdatePhase(ready, { type: "progress", received: 1, total: 1 })).toBe(ready);
    expect(nextUpdatePhase(indeterminate, { type: "failed", release: baseRelease, reason: "verify" })).toEqual({
      status: "failed", release: baseRelease, reason: "verify",
    });
    expect(nextUpdatePhase(ready, { type: "discard" })).toBe(IDLE_PHASE);

    expect([downloadPercent(0, 1000), downloadPercent(499, 1000), downloadPercent(1200, 1000), downloadPercent(10, null)])
      .toEqual([0, 49, 100, null]);

    expect(updateView(IDLE_PHASE, null)).toEqual({ kind: "none" });
    expect(updateView(IDLE_PHASE, baseRelease)).toEqual({ kind: "available", release: baseRelease });
    expect(updateView({ status: "downloading", release: baseRelease, received: 250, total: 1000 }, baseRelease))
      .toEqual({ kind: "downloading", release: baseRelease, percent: 25 });
    expect(updateView({ status: "ready", release: baseRelease }, null)).toEqual({ kind: "ready", release: baseRelease });
    expect(updateView({ status: "failed", release: baseRelease, reason: "install" }, baseRelease))
      .toEqual({ kind: "failed", release: baseRelease, reason: "install" });
  });

  it("gates automatic downloads on setting, newer release, unmetered Wi-Fi, and failure reason", () => {
    expect(shouldAutoDownload({ enabled: true, update: baseRelease, phase: IDLE_PHASE, network: WIFI })).toBe(true);
    expect(shouldAutoDownload({ enabled: false, update: baseRelease, phase: IDLE_PHASE, network: WIFI })).toBe(false);
    expect(shouldAutoDownload({ enabled: true, update: null, phase: IDLE_PHASE, network: WIFI })).toBe(false);

    for (const network of [
      CELLULAR,
      { ...WIFI, isConnectionExpensive: true },
      { ...WIFI, isConnectionExpensive: null },
      { ...WIFI, isConnected: false },
      null,
    ]) {
      expect(isUnmeteredWifi(network)).toBe(false);
      expect(shouldAutoDownload({ enabled: true, update: baseRelease, phase: IDLE_PHASE, network })).toBe(false);
    }

    const input = { enabled: true, update: baseRelease, network: WIFI };
    expect(shouldAutoDownload({ ...input, phase: { status: "failed", release: baseRelease, reason: "download" } })).toBe(true);
    expect(shouldAutoDownload({ ...input, phase: { status: "failed", release: baseRelease, reason: "verify" } })).toBe(false);
    expect(shouldAutoDownload({ ...input, phase: { status: "downloading", release: baseRelease, received: 0, total: null } })).toBe(false);
    expect(shouldAutoDownload({ ...input, phase: { status: "ready", release: baseRelease } })).toBe(false);
  });

  it("plans update folder cleanup and interprets HTTP download outcomes and expected sizes", () => {
    const file = (name: string, size = 10) => ({ name, size });
    expect(planUpdateFiles([file("4.apk"), file("4.json"), file("4.apk.part")], 3, null))
      .toEqual({ remove: ["4.apk.part"], ready: 4, partial: null });

    const cleanupPlan = planUpdateFiles(
      [file("3.apk"), file("3.json"), file("2.apk.part"), file("notes.txt"), file("4.apk.part"), file("5.apk.part")],
      3,
      null,
    );
    expect(cleanupPlan.remove.sort()).toEqual(["2.apk.part", "3.apk", "3.json", "4.apk.part", "notes.txt"]);
    expect(cleanupPlan).toMatchObject({ ready: null, partial: { versionCode: 5, size: 10 } });

    expect(planUpdateFiles([file("5.apk"), file("5.json"), file("6.apk.part")], 3, 5))
      .toEqual({ remove: ["6.apk.part"], ready: 5, partial: null });
    expect(planUpdateFiles([file("4.json"), file("4.apk.part", 700)], 3, 4))
      .toEqual({ remove: ["4.json"], ready: null, partial: { versionCode: 4, size: 700 } });
    expect(planUpdateFiles([file("4.apk"), file("4.apk.part", 0)], 3, null))
      .toEqual({ remove: ["4.apk", "4.apk.part"], ready: null, partial: null });

    expect([
      downloadOutcome(200, 0), downloadOutcome(404, 0), downloadOutcome(206, 500),
      downloadOutcome(200, 500), downloadOutcome(416, 500), downloadOutcome(500, 500),
    ]).toEqual(["ok", "fail", "ok", "restart", "restart", "fail"]);

    expect(expectedApkSize(fullRelease, { status: 200, headers: { "Content-Length": "5" } }, 0)).toBe(1000);
    expect(expectedApkSize(baseRelease, { status: 200, headers: { "Content-Length": "900" } }, 0)).toBe(900);
    expect(expectedApkSize(baseRelease, { status: 206, headers: { "content-length": "400" } }, 500)).toBe(900);
    expect(expectedApkSize(baseRelease, { status: 206, headers: { "Content-Range": "bytes 500-899/900", "Content-Length": "400" } }, 500)).toBe(900);
    expect(expectedApkSize(baseRelease, { status: 200, headers: {} }, 0)).toBeNull();
    expect(expectedApkSize(baseRelease, null, 0)).toBeNull();
  });
});

describe("update controller", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const phase = () => getUpdateState().phase;

  async function finish(index: number, { bytes, sha256 = fullRelease.sha256, status }: { bytes: number; sha256?: string; status?: number }) {
    await flush();
    const download = mockDownloads[index];
    const previous = download.resumeFrom > 0 ? (mockFiles.get(download.name)?.size ?? 0) : 0;
    mockFiles.set(download.name, { size: previous + bytes, sha256 });
    download.resolve({ status: status ?? (download.resumeFrom > 0 ? 206 : 200), headers: {} });
    await flush();
  }
  async function readyRelease() {
    const run = startUpdateDownload(fullRelease, { auto: false });
    await finish(0, { bytes: 1000 });
    await run;
  }

  const resetController = () => {
    resetAndroidReleaseCheck();
    resetUpdateController();
    mockFiles.clear();
    mockDownloads.length = 0;
    setUpdateState((current) => ({ ...current, latest: { at: Date.now(), release: fullRelease } }));
  };

  beforeEach(() => {
    mockActivePlatform = controllerPlatform;
    Platform.OS = "android";
    mockNetworkListeners.clear();
    mockNetwork = WIFI;
    jest.clearAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    resetController();
  });

  it("downloads with progress, deduplicates callers, verifies SHA-256/size, and writes manifest", async () => {
    const first = startUpdateDownload(fullRelease, { auto: false });
    const second = startUpdateDownload(fullRelease, { auto: true });
    expect(second).toBe(first);
    await flush();
    expect(controllerPlatform.download).toHaveBeenCalledWith(APK_URL, "4.apk.part", 0, expect.any(Function));
    expect(phase()).toEqual({ status: "downloading", release: fullRelease, received: 0, total: 1000 });
    mockDownloads[0].onProgress(420, 1000);
    expect(phase()).toMatchObject({ status: "downloading", received: 420, total: 1000 });
    await finish(0, { bytes: 1000 });
    await first;
    expect(controllerPlatform.download).toHaveBeenCalledTimes(1);
    expect(controllerPlatform.sha256).toHaveBeenCalledWith("4.apk.part");
    expect(phase()).toEqual({ status: "ready", release: fullRelease });
    expect([...mockFiles.keys()].sort()).toEqual(["4.apk", "4.json"]);
    expect(JSON.parse(mockFiles.get("4.json")!.text!)).toEqual(fullRelease);
  });

  it.each<[string, AndroidRelease, FakeFile, Record<string, string>, boolean]>([
    ["bad SHA-256", fullRelease, { size: 1000, sha256: "f".repeat(64) }, {}, true],
    ["HTTP size mismatch without manifest size/md5", { ...fullRelease, size: undefined, md5: undefined }, { size: 999 }, { "Content-Length": "1000" }, false],
    ["same-size bad SHA-256 without optional MD5", { ...fullRelease, md5: undefined }, { size: 1000, sha256: "b".repeat(64) }, {}, true],
  ])("fails verification and cleans up on %s", async (_label, rel, file, headers, expectShaCall) => {
    const run = startUpdateDownload(rel, { auto: false });
    await flush();
    mockFiles.set("4.apk.part", file);
    mockDownloads[0].resolve({ status: 200, headers });
    await run;
    if (!expectShaCall) expect(controllerPlatform.sha256).not.toHaveBeenCalled();
    expect(phase()).toEqual({ status: "failed", release: rel, reason: "verify" });
    expect(mockFiles.size).toBe(0);
  });

  it("accepts SHA-256-only manifests without length and fails when digest read throws", async () => {
    const legacy = { ...fullRelease, size: undefined, md5: undefined };
    const okRun = startUpdateDownload(legacy, { auto: false });
    await finish(0, { bytes: 1000 });
    await okRun;
    expect(phase()).toEqual({ status: "ready", release: legacy });

    resetController();
    controllerPlatform.sha256.mockRejectedValueOnce(new Error("Read error"));
    const badRun = startUpdateDownload(fullRelease, { auto: false });
    await finish(0, { bytes: 1000 });
    await badRun;
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "verify" });
    expect(mockFiles.size).toBe(0);
  });

  it("resumes partials, restarts on 200, keeps partial on dropped socket for retry, and deletes 404 pages", async () => {
    mockFiles.set("4.apk.part", { size: 400 });
    const run = startUpdateDownload(fullRelease, { auto: false });
    await flush();
    expect(mockDownloads[0].resumeFrom).toBe(400);
    expect(phase()).toMatchObject({ received: 400, total: 1000 });
    await finish(0, { bytes: 1000, status: 200 });
    expect(mockDownloads[1].resumeFrom).toBe(0);
    await finish(1, { bytes: 1000 });
    await run;
    expect(phase()).toEqual({ status: "ready", release: fullRelease });

    resetController();
    const dropped = startUpdateDownload(fullRelease, { auto: false });
    await flush();
    mockFiles.set("4.apk.part", { size: 300 });
    mockDownloads[0].reject(new Error("socket closed"));
    await dropped;
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "download" });
    expect(mockFiles.has("4.apk.part")).toBe(true);
    await retryUpdate();
    await flush();
    expect(mockDownloads[1].resumeFrom).toBe(300);

    resetController();
    const notFound = startUpdateDownload(fullRelease, { auto: false });
    await finish(0, { bytes: 120, status: 404 });
    await notFound;
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "download" });
    expect(mockFiles.size).toBe(0);
  });

  it("restores verified APKs on startup, rejects tampered caches, and drops unreadable manifests", async () => {
    mockFiles.set("4.apk", { size: 1000, sha256: fullRelease.sha256 });
    mockFiles.set("4.json", { size: 1, text: JSON.stringify(fullRelease) });
    mockFiles.set("3.apk", { size: 1000 });
    mockFiles.set("3.json", { size: 1, text: "{}" });
    mockFiles.set("2.apk.part", { size: 10 });
    await restoreUpdateFiles();
    expect(phase()).toEqual({ status: "ready", release: fullRelease });
    expect([...mockFiles.keys()].sort()).toEqual(["4.apk", "4.json"]);

    resetController();
    mockFiles.set("4.apk", { size: 1000, sha256: "b".repeat(64) });
    mockFiles.set("4.json", { size: 1, text: JSON.stringify(fullRelease) });
    await restoreUpdateFiles();
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "verify" });
    expect(mockFiles.size).toBe(0);
    expect(controllerPlatform.launchInstaller).not.toHaveBeenCalled();

    resetController();
    mockFiles.set("4.apk", { size: 1000, sha256: fullRelease.sha256 });
    mockFiles.set("4.json", { size: 1, text: "not json" });
    await restoreUpdateFiles();
    expect(phase()).toEqual({ status: "idle" });
    expect(mockFiles.size).toBe(0);
  });

  it("launches installer, retries install errors, detects missing/tampered APKs, dismisses prompt, and notifies only in background", async () => {
    setUpdateReadyNotice(() => ({ title: "t", body: "b", channelName: "c" }));
    await readyRelease();
    expect(controllerPlatform.notifyUpdateReady).not.toHaveBeenCalled();

    dismissInstallPrompt();
    expect(getUpdateState().promptDismissedVersion).toBe(4);
    expect(phase()).toEqual({ status: "ready", release: fullRelease });

    await installUpdate();
    expect(controllerPlatform.launchInstaller).toHaveBeenCalledWith("4.apk");
    expect(phase()).toEqual({ status: "ready", release: fullRelease });
    expect(getUpdateState().promptDismissedVersion).toBe(4);
    await installUpdate();
    expect(controllerPlatform.launchInstaller).toHaveBeenCalledTimes(2);

    controllerPlatform.launchInstaller.mockRejectedValueOnce(new Error("No activity"));
    await installUpdate();
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "install" });
    await retryUpdate();
    expect(controllerPlatform.launchInstaller).toHaveBeenCalledTimes(4);
    expect(phase()).toEqual({ status: "ready", release: fullRelease });

    controllerPlatform.launchInstaller.mockClear();
    mockFiles.delete("4.apk");
    await installUpdate();
    expect(controllerPlatform.launchInstaller).not.toHaveBeenCalled();
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "download" });

    resetUpdateController();
    mockFiles.clear();
    mockDownloads.length = 0;
    setUpdateReadyNotice((ready) => ({ title: "Update ready", body: ready.versionName, channelName: "App updates" }));
    controllerPlatform.isAppInBackground.mockReturnValue(true);
    await readyRelease();
    expect(controllerPlatform.notifyUpdateReady).toHaveBeenCalledWith({
      title: "Update ready", body: "1.0.3", channelName: "App updates",
    });
    controllerPlatform.isAppInBackground.mockReturnValue(false);

    mockFiles.set("4.apk", { size: 1000, sha256: "b".repeat(64) });
    await installUpdate();
    expect(controllerPlatform.launchInstaller).not.toHaveBeenCalled();
    expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "verify" });
    expect(mockFiles.size).toBe(0);
  });

  it("enforces network rules: unmetered Wi-Fi auto-download, pause on Wi-Fi loss, current build skip, and manual metered confirmation", async () => {
    mockNetwork = CELLULAR;
    await maybeAutoDownload(true);
    expect(controllerPlatform.download).not.toHaveBeenCalled();

    mockNetwork = WIFI;
    await maybeAutoDownload(false);
    expect(controllerPlatform.download).not.toHaveBeenCalled();

    await maybeAutoDownload(true);
    await flush();
    expect(controllerPlatform.download).toHaveBeenCalledTimes(1);
    for (const listener of mockNetworkListeners) listener(CELLULAR);
    await flush();
    expect(mockDownloads[0].pause).toHaveBeenCalled();
    expect(phase()).toEqual({ status: "idle" });

    // Wi-Fi lost before socket pause vs after watcher pause vs before request starts.
    resetUpdateController();
    mockFiles.clear();
    mockDownloads.length = 0;
    mockNetwork = WIFI;
    const race1 = startUpdateDownload(fullRelease, { auto: true });
    await flush();
    mockFiles.set("4.apk.part", { size: 300 });
    mockNetwork = CELLULAR;
    mockDownloads[0].reject(new Error("Software caused connection abort"));
    for (const listener of mockNetworkListeners) listener(CELLULAR);
    await race1;
    expect(phase()).toEqual({ status: "idle" });
    expect(mockFiles.get("4.apk.part")?.size).toBe(300);

    resetUpdateController();
    mockDownloads.length = 0;
    mockNetwork = WIFI;
    const race2 = startUpdateDownload(fullRelease, { auto: true });
    await flush();
    mockDownloads[0].pause.mockImplementation(async () => undefined);
    for (const listener of mockNetworkListeners) listener(CELLULAR);
    mockDownloads[0].reject(new Error("socket closed"));
    await race2;
    expect(phase()).toEqual({ status: "idle" });

    resetUpdateController();
    mockDownloads.length = 0;
    controllerPlatform.download.mockClear();
    mockNetwork = WIFI;
    const cancelledEarly = startUpdateDownload(fullRelease, { auto: true });
    for (const listener of mockNetworkListeners) listener(CELLULAR);
    await cancelledEarly;
    expect(controllerPlatform.download).not.toHaveBeenCalled();
    expect(phase()).toEqual({ status: "idle" });

    // Current build skips auto-download.
    setUpdateState((current) => ({ ...current, latest: { at: Date.now(), release: { ...fullRelease, versionCode: 3 } } }));
    mockNetwork = WIFI;
    await maybeAutoDownload(true);
    expect(controllerPlatform.download).not.toHaveBeenCalled();

    // Metered manual download asks first; unmetered starts directly.
    resetUpdateController();
    mockNetwork = CELLULAR;
    await requestUpdateDownload(fullRelease);
    expect(getUpdateState().meteredConfirm).toEqual(fullRelease);
    expect(controllerPlatform.download).not.toHaveBeenCalled();
    confirmMeteredDownload();
    await flush();
    expect(getUpdateState().meteredConfirm).toBeNull();
    expect(controllerPlatform.download).toHaveBeenCalledTimes(1);
    expect(mockNetworkListeners.size).toBe(0);

    resetUpdateController();
    controllerPlatform.download.mockClear();
    mockNetwork = WIFI;
    await requestUpdateDownload(fullRelease);
    await flush();
    expect(getUpdateState().meteredConfirm).toBeNull();
    expect(controllerPlatform.download).toHaveBeenCalledTimes(1);
  });

  it("handles delayed NetInfo Wi-Fi loss and auto-resumes one stalled download before failing", async () => {
    jest.useFakeTimers();
    try {
      const delayed = startUpdateDownload(fullRelease, { auto: true });
      await jest.advanceTimersByTimeAsync(0);
      mockDownloads[0].reject(new Error("socket closed"));
      await jest.advanceTimersByTimeAsync(0);
      mockNetwork = CELLULAR;
      await jest.advanceTimersByTimeAsync(2000);
      await delayed;
      expect(phase()).toEqual({ status: "idle" });

      resetUpdateController();
      mockDownloads.length = 0;
      mockFiles.clear();
      mockNetwork = WIFI;
      const stalled = startUpdateDownload(fullRelease, { auto: true });
      await jest.advanceTimersByTimeAsync(0);
      mockFiles.set("4.apk.part", { size: 300 });
      mockDownloads[0].reject(new Error("timeout"));
      await jest.advanceTimersByTimeAsync(2000);
      expect(mockDownloads).toHaveLength(2);
      expect(mockDownloads[1].resumeFrom).toBe(300);
      expect(phase()).toMatchObject({ status: "downloading" });
      mockDownloads[1].reject(new Error("timeout"));
      await jest.advanceTimersByTimeAsync(2000);
      await stalled;
      expect(mockDownloads).toHaveLength(2);
      expect(phase()).toEqual({ status: "failed", release: fullRelease, reason: "download" });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("AppReleaseCard, AppUpdateHost, and Settings > About release rows", () => {
  let fetchMock: jest.Mock;
  const renderWithHost = (children?: React.ReactNode) =>
    render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <AppUpdateHost />
        {children}
      </SafeAreaProvider>,
    );

  beforeEach(() => {
    mockActivePlatform = uiPlatform;
    resetAndroidReleaseCheck();
    resetUpdateController();
    resetWebRevision();
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => baseRelease }));
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  });

  describe.each(["en", "ar"] as const)("app release card (%s)", (locale) => {
    beforeEach(() => {
      mockSettings = makeSettings({ uiLanguage: locale, autoDownloadUpdates: false });
    });

    it("offers APK link on web without checking manifest", () => {
      Platform.OS = "web";
      render(<AppReleaseCard />);
      fireEvent.press(screen.getByText(strings[locale].appDownloadButton));
      expect(Linking.openURL).toHaveBeenCalledWith(ANDROID_LATEST_APK_URL);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("downloads in-app on Android", async () => {
      Platform.OS = "android";
      render(<AppReleaseCard />);
      expect(await screen.findByText(strings[locale].appUpdateSubtitle.replace("{{version}}", "1.0.3"))).toBeTruthy();
      fireEvent.press(screen.getByText(strings[locale].appUpdateButton));
      expect(fetchMock).toHaveBeenCalledWith(
        ANDROID_RELEASE_MANIFEST_URL,
        expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }),
      );
      await waitFor(() => expect(uiPlatform.download).toHaveBeenCalledWith(APK_URL, "4.apk.part", 0, expect.any(Function)));
      expect(Linking.openURL).not.toHaveBeenCalled();
      expect(await screen.findByText(strings[locale].appUpdateDownloadingTitle)).toBeTruthy();
      expect(screen.queryByText(strings[locale].appUpdateButton)).toBeNull();
    });

    it("recovers from verification failure on Android", async () => {
      Platform.OS = "android";
      render(<AppReleaseCard />);
      await screen.findByText(strings[locale].appUpdateButton);
      act(() => dispatchUpdateEvent({ type: "failed", release: baseRelease, reason: "verify" }));
      expect(screen.getByText(strings[locale].appUpdateFailedVerify)).toBeTruthy();
      fireEvent.press(screen.getByText(strings[locale].sharedTryAgain));
      await waitFor(() => expect(uiPlatform.download).toHaveBeenCalled());
    });

    it("renders size, progress, and install action on Android", async () => {
      Platform.OS = "android";
      fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ ...baseRelease, size: 412_000_000 }) }));
      render(<AppReleaseCard />);
      const size = locale === "ar" ? "٤١٢ ميغابايت" : "412 MB";
      expect(await screen.findByText(strings[locale].appUpdateSubtitleSize.replace("{{version}}", "1.0.3").replace("{{size}}", size))).toBeTruthy();
      act(() => dispatchUpdateEvent({ type: "start", release: baseRelease, received: 420, total: 1000 }));
      const percent = locale === "ar" ? "٤٢٪" : "42%";
      expect(screen.getByText(strings[locale].appUpdateDownloadingProgress.replace("{{version}}", "1.0.3").replace("{{progress}}", percent))).toBeTruthy();
      act(() => dispatchUpdateEvent({ type: "verified", release: baseRelease }));
      fireEvent.press(screen.getByText(strings[locale].appUpdateInstallButton));
      await waitFor(() => expect(uiPlatform.launchInstaller).toHaveBeenCalledWith("4.apk"));
      expect(Linking.openURL).not.toHaveBeenCalled();
    });
  });

  it("dismisses install prompt on Later", async () => {
    Platform.OS = "android";
    renderWithHost(<AppReleaseCard />);
    act(() => dispatchUpdateEvent({ type: "verified", release: baseRelease }));
    expect(await screen.findByText(strings.en.appUpdateInstallNow)).toBeTruthy();
    expect(screen.getByText(strings.en.appUpdateReadyMessage.replace("{{version}}", "1.0.3"))).toBeTruthy();
    fireEvent.press(screen.getByText(strings.en.appUpdateLater));
    expect(getUpdateState().promptDismissedVersion).toBe(4);
    await waitFor(() => expect(screen.queryByText(strings.en.appUpdateInstallNow)).toBeNull());
    expect(screen.getByText(strings.en.appUpdateInstallButton)).toBeTruthy();
    expect(uiPlatform.launchInstaller).not.toHaveBeenCalled();
  });

  it("launches installer on Install now", async () => {
    Platform.OS = "android";
    renderWithHost();
    act(() => dispatchUpdateEvent({ type: "verified", release: baseRelease }));
    fireEvent.press(await screen.findByText(strings.en.appUpdateInstallNow));
    await waitFor(() => expect(uiPlatform.launchInstaller).toHaveBeenCalledWith("4.apk"));
  });

  it("confirms metered download prompt before downloading", async () => {
    Platform.OS = "android";
    uiPlatform.getNetwork.mockResolvedValueOnce(CELLULAR);
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ ...baseRelease, size: 412_000_000 }) }));
    renderWithHost(<AppReleaseCard />);
    fireEvent.press(await screen.findByText(strings.en.appUpdateButton));
    expect(await screen.findByText(strings.en.appUpdateMeteredMessage.replace("{{version}}", "1.0.3").replace("{{size}}", "412 MB"))).toBeTruthy();
    expect(uiPlatform.download).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText(strings.en.appUpdateDownloadNow));
    await waitFor(() => expect(uiPlatform.download).toHaveBeenCalled());
  });

  it.each([true, false])("honors autoDownloadUpdates=%s on Android host mount", async (autoDownloadUpdates) => {
    Platform.OS = "android";
    mockSettings = makeSettings({ uiLanguage: "en", autoDownloadUpdates });
    renderWithHost();
    if (autoDownloadUpdates) {
      await waitFor(() => expect(uiPlatform.download).toHaveBeenCalledWith(expect.any(String), "4.apk.part", 0, expect.any(Function)));
      expect(getUpdateState().phase.status).toBe("downloading");
    } else {
      await waitFor(() => expect(getUpdateState().latest).not.toBeNull());
      await act(async () => undefined);
      expect(uiPlatform.download).not.toHaveBeenCalled();
    }
  });

  it("hides card on current build and suppresses both Host and Card on side-by-side QA build", async () => {
    Platform.OS = "android";
    mockApplication.nativeBuildVersion = "4";
    const cur = render(<AppReleaseCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(cur.queryByText(strings.en.appUpdateButton)).toBeNull();
    cur.unmount();

    resetAndroidReleaseCheck();
    resetUpdateController();
    fetchMock.mockClear();
    uiPlatform.listFiles.mockClear();
    mockApplication.applicationId = "com.anonymous.hafiz.qa";
    mockApplication.nativeBuildVersion = "3";
    expect(render(<AppUpdateHost />).toJSON()).toBeNull();
    expect(render(<AppReleaseCard />).toJSON()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uiPlatform.listFiles).not.toHaveBeenCalled();
  });

  it("renders Settings > About release rows for web, Android, and iOS (W14)", async () => {
    Platform.OS = "web";
    fetchMock.mockImplementation(async (url: string) =>
      url === "/__release.json"
        ? { ok: true, json: async () => ({ commit: "0123456789abcdef0123456789abcdef01234567" }) }
        : { ok: true, json: async () => baseRelease },
    );
    const web = renderHook(() => useAppReleaseRows());
    await waitFor(() => expect(web.result.current[0].description).toBe("Web build 0123456"));
    expect(web.result.current.map((r) => r.key)).toEqual(["web-version", "apk"]);
    expect(web.result.current[0].title).toBe("Version 1.0.1");
    expect(web.result.current[0].onPress).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalledWith(ANDROID_RELEASE_MANIFEST_URL, expect.anything());
    web.unmount();

    resetAndroidReleaseCheck();
    resetUpdateController();
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => baseRelease }));
    Platform.OS = "android";
    const android = renderHook(() => useAppReleaseRows());
    await waitFor(() => expect(android.result.current[0].title).toBe(strings.en.appUpdateTitle));
    act(() => android.result.current[0].onPress?.());
    await waitFor(() => expect(uiPlatform.download).toHaveBeenCalled());
    expect(Linking.openURL).not.toHaveBeenCalled();
    await waitFor(() => expect(android.result.current[0].title).toBe(strings.en.appUpdateDownloadingTitle));
    expect(android.result.current[0].onPress).toBeUndefined();
    act(() => dispatchUpdateEvent({ type: "verified", release: baseRelease }));
    expect(android.result.current[0].title).toBe(strings.en.appUpdateInstallButton);
    act(() => android.result.current[0].onPress?.());
    await waitFor(() => expect(uiPlatform.launchInstaller).toHaveBeenCalledWith("4.apk"));
    android.unmount();

    resetAndroidReleaseCheck();
    resetUpdateController();
    fetchMock.mockClear();
    Platform.OS = "ios";
    const ios = renderHook(() => useAppReleaseRows());
    expect(ios.result.current).toHaveLength(1);
    expect(ios.result.current[0].description).toBe("Version 1.0.2");
    expect(ios.result.current[0].onPress).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("issue report link, release notes, web revision, and account sync/logout copy", () => {
  const body = (url: string) => decodeURIComponent(new URL(url).searchParams.get("body") ?? "");

  it("builds sanitized issue report URLs, validates release notes, and parses web revisions", () => {
    const basic = buildIssueReportUrl({ version: "1.0.1", platform: "android", language: "ar", revision: "abc1234" });
    expect(basic.startsWith(`${ISSUE_COMPOSER_URL}?`)).toBe(true);
    expect(body(basic)).toContain("App version: 1.0.1");
    expect(body(basic)).toContain("Web build: abc1234");
    expect(body(basic)).toContain("Platform: android");
    expect(body(basic)).toContain("App language: ar");
    expect(new URL(basic).searchParams.get("title")).toBeNull();

    const ayahUrl = buildIssueReportUrl({
      version: "1.0.1", platform: "web", language: "en",
      ayah: { surah: 2, ayah: 255, tab: "Tafsir", source: "Al-Muyassar" },
    });
    expect(new URL(ayahUrl).searchParams.get("title")).toBe("Ayah 2:255: ");
    expect(body(ayahUrl)).toContain("Ayah: 2:255\nTab: Tafsir\nSource: Al-Muyassar");

    const dirty = body(
      buildIssueReportUrl({
        version: "../../etc/passwd", platform: "linux", language: "en", revision: "not-a-sha",
        ayah: { surah: 2, ayah: 255, tab: "me@example.com", source: "/data/user/0/app/files" },
      }),
    );
    expect(dirty).toContain("App version: unknown");
    expect(dirty).toContain("Platform: unknown");
    for (const forbidden of ["Web build", "@example.com", "/data/user", "passwd"]) expect(dirty).not.toContain(forbidden);
    expect(buildIssueReportUrl({ version: "1", platform: "ios", language: "en", ayah: { surah: 115, ayah: 1 } })).not.toContain("title=");

    for (const notes of Object.values(BUNDLED_RELEASE_NOTES)) {
      expect(notes.en.length).toBeLessThanOrEqual(MAX_RELEASE_NOTE_BULLETS);
      expect(notes.ar.length).toBe(notes.en.length);
    }
    expect(releaseNotesFor("0.0.0-none", "en")).toBeNull();
    expect(releaseNotesFor(null, "ar")).toBeNull();
    const [version] = Object.keys(BUNDLED_RELEASE_NOTES);
    expect(releaseNotesFor(version, "ar")).toEqual(BUNDLED_RELEASE_NOTES[version].ar);

    expect(parseWebRevision({ commit: "a".repeat(40) })).toBe("aaaaaaa");
    expect(parseWebRevision({ commit: "main" })).toBeNull();
    expect(parseWebRevision(null)).toBeNull();

    expect(strings.en.logoutConfirmLocal).toBe("Local study data stays on this device. Sync stops until you sign in.");
    expect(strings.ar.logoutConfirmLocal).toBe("تبقى بيانات الدراسة المحلية على هذا الجهاز. تتوقف المزامنة حتى تسجّل الدخول.");
  });

  it.each(["en", "ar"] as const)("renders honest account sync and sign-out copy in %s", (language) => {
    const s = strings[language];
    expect(accountSyncSummary({ status: "synced", pendingCount: 0, failure: null }, false, s, language).text).toBe(s.accountSyncUpToDate);
    expect(lastSyncedLabel(null, s, language)).toBe(s.accountNotSyncedYet);
    expect(lastSyncedLabel("2026-11-15T10:00:00Z", s, language, Date.parse("2026-11-15T10:05:00Z"))).toMatch(
      language === "ar" ? /^آخر مزامنة: / : /^Last synced: /,
    );

    const summary = (failure: "offline" | "partial" | "failed" | null, pendingCount = 0) =>
      accountSyncSummary({ status: failure ? "error" : "idle", pendingCount, failure }, false, s, language);
    expect(summary("offline").text).toBe(s.accountSyncFailedOffline);
    expect(summary("partial")).toEqual({ text: s.accountSyncFailedPartial, tone: "error" });
    expect(summary("failed")).toEqual({ text: s.accountSyncFailedServer, tone: "error" });
    expect(summary(null, 3).text).toContain(language === "ar" ? "٣" : "3");
    expect(accountSyncSummary({ status: "idle", pendingCount: 2, failure: "failed" }, true, s, language).text).toBe(s.accountSyncPausedHint);

    expect(logoutConfirmMessage({ kind: "known", count: 4 }, s, language)).toContain(s.logoutConfirmLocal);
    expect(logoutConfirmMessage({ kind: "known", count: 4 }, s, language)).toContain(language === "ar" ? "٤" : "4");
    expect(logoutConfirmMessage({ kind: "unknown" }, s, language)).toContain(s.logoutPendingUnknown);
    expect(logoutConfirmMessage({ kind: "checking" }, s, language)).not.toMatch(/[0٠]/);
  });
});
