import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform } from "react-native";
import type { Router } from "expo-router";
import * as WebBrowser from "@/lib/auth/web-browser";
import type { AppDatabase } from "@/lib/database/types";
import { useAuthStore } from "@/lib/auth/store";
import { errorMessage } from "@/lib/error-message";
import type { UIStrings } from "@/lib/i18n/strings";
import { getQfOAuthRedirectUri, readQfCallbackParams } from "@/lib/quran-foundation/oauth-redirect";
import {
  beginQfOAuthConnection,
  disconnectQfUser,
  getQfConnectionStatus,
  getQfLinkedIdentityState,
} from "@/lib/quran-foundation/user";
import { runFullQfUserSync, runInitialQfUserSyncCall } from "@/lib/sync/sync-engine";
import type { QfConnectionStatus } from "@/lib/quran-foundation/user-types";
import { isSafeHttpsUrl } from "@/lib/safe-url";

async function openQfAuthorizationUrl(url: string): Promise<void> {
  if (!isSafeHttpsUrl(url)) throw new Error("Invalid authorization URL");
  const location = typeof window !== "undefined" ? window.location : undefined;
  if (location?.assign) {
    location.assign(url);
    return;
  }
  await Linking.openURL(url);
}

export function useQuranFoundationSettings(params: {
  db: AppDatabase;
  router: Router;
  accountId: string | null;
  configured: boolean;
  qfSyncEnabled: boolean;
  qfParam: string | string[] | undefined;
  qfErrorParam: string | string[] | undefined;
  sectionParam: string | undefined;
  s: UIStrings;
}) {
  const { db, router, accountId, configured, qfSyncEnabled, qfParam, qfErrorParam, sectionParam, s } = params;

  const [qfStatus, setQfStatus] = useState<QfConnectionStatus>("disconnected");
  const [qfBusy, setQfBusy] = useState(false);
  const [qfMessage, setQfMessage] = useState<string | null>(null);

  const latestQfStatusRequest = useRef(0);
  const handledQfCallback = useRef<string | null>(null);
  const latestQfCallback = useRef(0);
  const qfActionSeq = useRef(0);
  const qfBusyRef = useRef(false);
  const accountGeneration = useRef(0);

  useEffect(
    () => () => {
      accountGeneration.current += 1;
      qfActionSeq.current += 1;
      qfBusyRef.current = false;
      handledQfCallback.current = null;
    },
    [],
  );

  useEffect(() => {
    accountGeneration.current += 1;
    qfActionSeq.current += 1;
    qfBusyRef.current = false;
    setQfStatus("disconnected");
    setQfMessage(null);
    setQfBusy(false);
  }, [accountId]);

  const captureAccount = useCallback(() => {
    const generation = accountGeneration.current;
    return () => generation === accountGeneration.current && (useAuthStore.getState().user?.id ?? null) === accountId;
  }, [accountId]);

  const refreshQfStatus = useCallback(
    async (fallback: QfConnectionStatus = "disconnected") => {
      const isCurrentAccount = captureAccount();
      if (!isCurrentAccount()) return;
      const request = ++latestQfStatusRequest.current;
      const isCurrent = () => request === latestQfStatusRequest.current && isCurrentAccount();
      const publish = (next: QfConnectionStatus) => {
        if (isCurrent()) setQfStatus(next);
        return next;
      };
      if (!configured || !accountId || !qfSyncEnabled) return publish("disconnected");
      const status = await getQfConnectionStatus().catch(() => null);
      if (!isCurrent()) return;
      if (status?.ok) {
        if (status.status === "disconnected") {
          const linked = await getQfLinkedIdentityState().catch(() => null);
          return publish(linked?.linked ? "linked_no_sync" : "disconnected");
        }
        return publish(status.status);
      }
      if (status?.code === "needs_reauth") return publish("needs_reauth");
      if (status?.code === "not_connected") return publish("disconnected");
      return publish(fallback);
    },
    [accountId, captureAccount, configured, qfSyncEnabled],
  );

  useEffect(() => {
    refreshQfStatus().catch(console.warn);
  }, [refreshQfStatus]);

  const qfSyncMessage = useCallback(
    (status: string) =>
      status === "synced"
        ? s.qfSyncComplete
        : status === "needs_reauth"
          ? s.qfNeedsReauth
          : status === "failed"
            ? s.qfSyncFailed
            : s.qfFinishConnection,
    [s.qfFinishConnection, s.qfNeedsReauth, s.qfSyncComplete, s.qfSyncFailed],
  );

  useEffect(() => {
    const qf = Array.isArray(qfParam) ? qfParam[0] : qfParam;
    const qfError = Array.isArray(qfErrorParam) ? qfErrorParam[0] : qfErrorParam;
    if (!qf && !qfError) {
      handledQfCallback.current = null;
      return;
    }
    const callbackKey = `${qf ?? ""}|${qfError ?? ""}`;
    if (handledQfCallback.current === callbackKey) return;
    handledQfCallback.current = callbackKey;
    router.replace({
      pathname: "/settings",
      params: { category: "account", ...(sectionParam ? { section: sectionParam } : {}) },
    });
    const callback = ++latestQfCallback.current;
    const isCurrentAccount = captureAccount();
    const isCurrent = () => callback === latestQfCallback.current && isCurrentAccount();
    const finishCallback = async () => {
      if (qfError) {
        setQfBusy(false);
        setQfMessage(qfError);
        await refreshQfStatus();
        return;
      }
      if (qf === "connected") {
        const actionId = ++qfActionSeq.current;
        qfBusyRef.current = true;
        setQfBusy(true);
        setQfMessage(null);
        try {
          const status = await refreshQfStatus();
          if (!isCurrent() || actionId !== qfActionSeq.current) return;
          if (status === "connected") {
            const result = await runInitialQfUserSyncCall(db);
            if (!isCurrent() || actionId !== qfActionSeq.current) return;
            setQfMessage(qfSyncMessage(result.status));
          } else {
            setQfMessage(s.qfFinishConnection);
          }
        } catch (err) {
          if (isCurrent() && actionId === qfActionSeq.current) setQfMessage(errorMessage(err) || s.qfSyncFailed);
        } finally {
          if (actionId === qfActionSeq.current) {
            qfBusyRef.current = false;
            if (isCurrent()) setQfBusy(false);
          }
        }
      }
    };
    finishCallback().catch(console.warn);
  }, [captureAccount, db, qfErrorParam, qfParam, qfSyncMessage, refreshQfStatus, router, sectionParam, s.qfFinishConnection, s.qfSyncFailed]);

  const handleQfConnect = useCallback(async () => {
    if (qfBusyRef.current) return;
    const isCurrentAccount = captureAccount();
    const actionId = ++qfActionSeq.current;
    const isCurrentAction = () => isCurrentAccount() && actionId === qfActionSeq.current;
    qfBusyRef.current = true;
    setQfBusy(true);
    setQfMessage(null);
    try {
      const redirectUri = getQfOAuthRedirectUri();
      const response = await beginQfOAuthConnection(redirectUri, "/settings");
      if (!isCurrentAction()) return;
      if (!response.ok) throw new Error(response.message);
      if (!isSafeHttpsUrl(response.authorizationUrl)) throw new Error(s.qfConnectionFailed);
      setQfMessage(s.qfConnectionStarted);
      if (Platform.OS === "web") {
        await openQfAuthorizationUrl(response.authorizationUrl);
        return;
      }
      const result = await WebBrowser.openAuthSessionAsync(response.authorizationUrl, redirectUri);
      if (!isCurrentAction()) return;
      if (result.type === "success" && result.url) {
        router.push({ pathname: "/auth/qf-callback", params: readQfCallbackParams(result.url) });
      } else {
        setQfMessage(null);
      }
    } catch (err) {
      if (isCurrentAction()) setQfMessage(errorMessage(err) || s.qfConnectionFailed);
    } finally {
      if (actionId === qfActionSeq.current) {
        qfBusyRef.current = false;
        if (isCurrentAccount()) setQfBusy(false);
      }
    }
  }, [captureAccount, router, s.qfConnectionFailed, s.qfConnectionStarted]);

  const handleQfDisconnect = useCallback(async () => {
    if (qfBusyRef.current) return;
    const isCurrentAccount = captureAccount();
    const actionId = ++qfActionSeq.current;
    const isCurrentAction = () => isCurrentAccount() && actionId === qfActionSeq.current;
    const previous = qfStatus;
    latestQfStatusRequest.current += 1;
    qfBusyRef.current = true;
    setQfBusy(true);
    setQfStatus("disconnected");
    setQfMessage(s.qfDisconnected);
    try {
      const result = await disconnectQfUser().catch(() => null);
      if (!isCurrentAction()) return;
      if (!result?.ok) setQfMessage(s.qfDisconnectFailed);
      await refreshQfStatus(result?.ok ? "disconnected" : previous);
    } finally {
      if (actionId === qfActionSeq.current) {
        qfBusyRef.current = false;
        if (isCurrentAccount()) setQfBusy(false);
      }
    }
  }, [captureAccount, qfStatus, refreshQfStatus, s.qfDisconnected, s.qfDisconnectFailed]);

  const handleQfManualSync = useCallback(async () => {
    if (qfBusyRef.current) return;
    const isCurrentAccount = captureAccount();
    const actionId = ++qfActionSeq.current;
    const isCurrentAction = () => isCurrentAccount() && actionId === qfActionSeq.current;
    qfBusyRef.current = true;
    setQfBusy(true);
    setQfMessage(null);
    try {
      const result = await runFullQfUserSync(db);
      if (!isCurrentAction()) return;
      await refreshQfStatus();
      if (!isCurrentAction()) return;
      setQfMessage(qfSyncMessage(result.status));
    } catch (err) {
      if (isCurrentAction()) setQfMessage(errorMessage(err) || s.qfSyncFailed);
    } finally {
      if (actionId === qfActionSeq.current) {
        qfBusyRef.current = false;
        if (isCurrentAccount()) setQfBusy(false);
      }
    }
  }, [captureAccount, db, qfSyncMessage, refreshQfStatus, s.qfSyncFailed]);

  const qfActionLabel =
    qfStatus === "connected" ? s.qfManualSync : qfStatus === "disconnected" ? s.qfConnect : s.qfReconnect;

  return {
    qfStatus,
    qfActionLabel,
    qfBusy,
    qfMessage,
    handleQfConnect,
    handleQfDisconnect,
    handleQfManualSync,
  };
}
