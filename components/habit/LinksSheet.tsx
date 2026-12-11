import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { Switch } from "@/components/ui/Switch";
import { Text } from "@/components/ui/Text";
import { useAuthStore } from "@/lib/auth/store";
import type { AppDatabase } from "@/lib/database/types";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { formatShortDate } from "@/lib/engagement/home-card";
import {
  cheerChoices,
  cheeredToday,
  linkOffers,
  linksFor,
  togetherMilestones,
  togetherShown,
  type LinkCheerKind,
  type LinkView,
} from "@/lib/engagement/links";
import {
  createChildTeacherInvite,
  createLinkInvite,
  joinLink,
  leaveLink,
  markLinkNoteSeen,
  redeemParentCode,
  refreshLinks,
  sendLinkCheer,
  setLinkCheersShown,
  setLinkCue,
  setLinkShare,
  type LinkError,
} from "@/lib/engagement/links-load";
import {
  LINK_STALE_MS,
  readLinkCache,
  readLinkCheersOff,
  readLinkCuesOff,
  readLinkNotesSeen,
  markTogetherMilestone,
  readTogetherShown,
} from "@/lib/engagement/links-read";
import { readBackgroundStandby } from "@/lib/engagement/standby-store";
import { localDateOf, type LocalDate } from "@/lib/habit/dates";
import { loadHabitOverview } from "@/lib/habit/queries";
import { useStrings } from "@/lib/i18n/useStrings";
import { manropeStyle } from "@/lib/ui/direction";

type Props = {
  open: boolean;
  onClose: () => void;
  db: AppDatabase;
  language: "en" | "ar";
  /** Opens sign-in, for an adult without an account (link.signIn). */
  onSignIn: () => void;
  /** GR1-03: the first-week invite opens the sheet and asks for this code at once, if it is offered. */
  start?: "buddy" | "teacher" | null;
};

type Loaded = Readonly<{
  links: readonly LinkView[];
  child: boolean;
  /** The links came through a child device's link token, which has no account to change switches. */
  deviceLinks: boolean;
  today: LocalDate;
  keptToday: boolean;
  showStreak: boolean;
  cuesOff: ReadonlySet<string>;
  /** GR1-03: links whose "Show cheers from" switch is off on this device. */
  cheersOff: ReadonlySet<string>;
  notesSeen: ReadonlySet<string>;
  /** GR1-06: together milestones recorded on the account, with the date each first showed. */
  togetherShownOn: ReadonlyMap<string, LocalDate>;
  /** "Kept today" comes from a pull made today. */
  pulledToday: boolean;
  stale: boolean;
  rare: boolean;
}>;

type Code = Readonly<{ code: string; body: "inviteBody" | "teacherBody" | "childCode" }>;

const CODE_PATTERN = /^[A-Za-z2-9-\s]{6,10}$/;

const LINK_ERROR_KEYS: Partial<Record<LinkError, string>> = {
  invalid_code: "link.error.code",
  own_code: "link.error.code",
  unknown_device: "link.error.code",
  link_limit: "link.error.limit",
  link_exists: "link.error.exists",
  too_many_attempts: "link.error.tries",
  already_sent: "cheer.sentToday",
  signed_out: "link.signIn",
};

/**
 * Engagement 6.9: buddies, a teacher and a parent. Opened from Settings, where a child profile's
 * practice block sits behind the settings lock, so the parent makes the child's links under it.
 * Each link shows only "Kept today", "Recited to you today", the days kept together, a child's
 * streak for its parent, the per-link switches, one preset cheer a day and Leave.
 */
export function LinksSheet(props: Props) {
  if (!props.open) return null;
  return <LinksSheetContent {...props} />;
}

function LinksSheetContent({ open, onClose, db, language, onSignIn, start = null }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<LinkError | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const live = useRef(0);
  const accountGenRef = useRef(0);
  const mountedRef = useRef(true);
  const s = useStrings();
  const t = (key: string, values: CopyValues = {}) => renderCopy(key, values, { language }) ?? "";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      live.current += 1;
      accountGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    accountGenRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setCode(null);
    setError(null);
    setSent(null);
    setConfirmLeave(null);
  }, [userId]);

  const load = useCallback(
    async (pull: boolean) => {
      const request = ++live.current;
      const overview = await loadHabitOverview(db);
      if (pull) await refreshLinks(db, { force: true }).catch(() => null);
      const [cache, cuesOff, cheersOff, notesSeen, togetherShownOn, standby] = await Promise.all([
        readLinkCache(db),
        readLinkCuesOff(db),
        readLinkCheersOff(db),
        readLinkNotesSeen(db),
        readTogetherShown(db).catch(() => new Map<string, LocalDate>()),
        readBackgroundStandby(db, overview.today).catch(() => null),
      ]);
      if (!mountedRef.current || request !== live.current) return;
      const child = overview.settings.profile === "child";
      const now = Date.now();
      setLoaded({
        links: linksFor(cache, { userId, child }),
        child,
        deviceLinks: cache?.mode === "device",
        today: overview.today,
        keptToday: overview.streak.doneToday,
        showStreak: overview.settings.showStreak,
        cuesOff,
        cheersOff,
        notesSeen,
        togetherShownOn,
        pulledToday: cache ? localDateOf(new Date(cache.fetchedAt)) === overview.today : false,
        stale: cache ? now - Date.parse(cache.fetchedAt) > LINK_STALE_MS : false,
        rare: Platform.OS === "android" && (standby === "rare" || standby === "restricted"),
      });
    },
    [db, userId],
  );

  useEffect(() => {
    if (!open) return;
    void load(true).catch(() => undefined);
  }, [open, load]);

  // The first-view note on days kept together (link.together.note) shows once per link.
  useEffect(() => {
    if (!loaded) return;
    for (const link of loaded.links) {
      if (togetherShown(link) && !loaded.notesSeen.has(link.id))
        void markLinkNoteSeen(db, link.id).catch(() => undefined);
    }
    // GR1-06: a shared milestone shown here is recorded on the account, so Home and the other device agree.
    for (const milestone of togetherMilestones(loaded.links, loaded.togetherShownOn, loaded.today))
      void markTogetherMilestone(db, milestone.key).catch(() => undefined);
  }, [db, loaded]);

  const close = () => {
    setCode(null);
    setTyped("");
    setError(null);
    setSent(null);
    setConfirmLeave(null);
    onClose();
  };

  const run = async (action: () => Promise<{ ok: boolean; error?: LinkError }>, after?: () => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const ownerGen = accountGenRef.current;
    const isCurrent = () => mountedRef.current && ownerGen === accountGenRef.current;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (!isCurrent()) return;
      if (result.ok) after?.();
      else setError(result.error ?? "failed");
      await load(false);
    } catch {
      if (isCurrent()) setError("failed");
    } finally {
      if (ownerGen === accountGenRef.current) busyRef.current = false;
      if (isCurrent()) setBusy(false);
    }
  };

  const toggleLocalSwitch = (
    linkId: string,
    field: "cuesOff" | "cheersOff",
    enabled: boolean,
    write: () => Promise<void>,
  ) => {
    const ownerGen = accountGenRef.current;
    const isCurrent = () => mountedRef.current && ownerGen === accountGenRef.current;
    setError(null);
    setLoaded((prev) => {
      if (!prev) return prev;
      const nextSet = new Set(prev[field]);
      if (enabled) nextSet.delete(linkId);
      else nextSet.add(linkId);
      return { ...prev, [field]: nextSet };
    });
    void write()
      .then(() => {
        if (isCurrent()) return load(false);
      })
      .catch(() => {
        if (!isCurrent()) return;
        setError("failed");
        void load(false).catch(() => undefined);
      });
  };

  const invite = (want: "buddy" | "teacher" | "child_parent") =>
    run(async () => {
      const result = await createLinkInvite(want);
      if (result.ok)
        setCode({
          code: result.code,
          body: want === "buddy" ? "inviteBody" : want === "teacher" ? "teacherBody" : "childCode",
        });
      return result;
    });

  const childTeacher = () =>
    run(async () => {
      const result = await createChildTeacherInvite(db);
      if (result.ok) setCode({ code: result.code, body: "teacherBody" });
      return result;
    });

  const join = () => {
    const value = typed.trim();
    if (!CODE_PATTERN.test(value)) {
      setError("invalid_code");
      return;
    }
    void run(
      () => (loaded?.child ? redeemParentCode(db, value) : joinLink(db, value)),
      () => setTyped(""),
    );
  };

  const cheer = (link: LinkView, kind: LinkCheerKind) =>
    run(
      () => sendLinkCheer(db, link.id, kind, loaded?.today ?? localDateOf(new Date())),
      () => setSent(link.id),
    );

  const leave = (link: LinkView) => {
    if (confirmLeave !== link.id) {
      setConfirmLeave(link.id);
      return;
    }
    setConfirmLeave(null);
    void run(() => leaveLink(db, link.id, { userId, child: loaded?.child ?? false }));
  };

  const errorText = (value: LinkError | null) => (value ? t(LINK_ERROR_KEYS[value] ?? "link.error.failed") : null);

  const offers = loaded ? linkOffers({ links: loaded.links, child: loaded.child, signedIn: userId !== null }) : null;
  // The first-week invite's choice runs once per opening, after the links load, where it is offered.
  const started = useRef(false);
  useEffect(() => {
    if (!open) started.current = false;
  }, [open]);
  useEffect(() => {
    if (!open || !start || !offers || started.current || code) return;
    started.current = true;
    if (offers[start]) void invite(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per opening when the offers load.
  }, [open, start, offers?.buddy, offers?.teacher]);
  const canJoin = loaded ? (loaded.child ? offers?.parentCode : userId !== null) : false;

  const label = (text: string, strong = false) => (
    <Text dir={dir} style={manropeStyle(strong ? 15 : 14, strong ? "bold" : "medium", { lineHeight: 21 })} className="text-charcoal dark:text-neutral-100">
      {text}
    </Text>
  );
  const caption = (text: string) => (
    <Text dir={dir} variant="caption" style={{ lineHeight: 18 }}>
      {text}
    </Text>
  );
  const switchRow = (text: string, value: boolean, onChange: (next: boolean) => void) => (
    <MirroredRow dir={dir} className="items-center justify-between gap-3" style={{ minHeight: 44 }}>
      <View style={{ flex: 1 }}>{label(text)}</View>
      <Switch accessibilityLabel={text} value={value} onValueChange={onChange} disabled={busy} />
    </MirroredRow>
  );

  const nameOf = (link: LinkView) => link.name ?? t("link.childName");
  const roleOf = (link: LinkView) =>
    link.role === "learner" ? t("link.roleTeacher") : link.role === "child" ? t("link.roleParent") : null;

  const linkCard = (link: LinkView) => {
    if (!loaded) return null;
    const together = togetherShown(link);
    const milestone = togetherMilestones([link], loaded.togetherShownOn, loaded.today)[0] ?? null;
    const choices = cheerChoices(link, loaded.keptToday);
    const cheered = cheeredToday(link, loaded.today) || sent === link.id;
    const role = roleOf(link);
    return (
      <Card key={link.id} elevation="low" className="p-4" testID={`link-${link.id}`}>
        <View style={{ gap: 8 }}>
          {label(nameOf(link), true)}
          {role ? caption(role) : null}
          {loaded.pulledToday && link.otherKeptToday ? label(t("link.keptToday")) : null}
          {loaded.pulledToday && link.recitedToday ? label(t("link.recitedToYou")) : null}
          {link.otherStreak !== null && loaded.showStreak ? label(t("link.streak", { days: link.otherStreak })) : null}
          {together ? (
            <View style={{ gap: 4 }}>
              {label(
                t("link.together", { togetherDays: together.days, date: formatShortDate(together.through!, language) }),
              )}
              {milestone ? label(t("link.together.milestone", { buddy: milestone.name, days: milestone.days })) : null}
              {together.onHold ? caption(t("link.together.hold")) : null}
              {!loaded.notesSeen.has(link.id) ? caption(t("link.together.note")) : null}
            </View>
          ) : null}
          {/* link_set_share is an account call: a child device's teacher link has no account behind it. */}
          {link.role === "buddy" || (link.role === "learner" && !loaded.deviceLinks)
            ? switchRow(
                t("link.shareKept"),
                link.shareKept,
                (next) => void run(() => setLinkShare(db, link.id, { shareKept: next })),
              )
            : null}
          {link.role === "buddy"
            ? switchRow(
                t("link.shareTogether"),
                link.shareTogether,
                (next) => void run(() => setLinkShare(db, link.id, { shareTogether: next })),
              )
            : null}
          {link.role === "buddy" && link.name
            ? switchRow(
                t("link.keptCue", { buddy: link.name }),
                !loaded.cuesOff.has(link.id),
                (next) => toggleLocalSwitch(link.id, "cuesOff", next, () => setLinkCue(db, link.id, next)),
              )
            : null}
          {/* GR1-03: the sides a cheer can reach (a buddy, a teacher's learner, a parent's child) may
              stop one person's cheers on this device, on Home and in reminders. */}
          {link.role === "buddy" || link.role === "learner" || link.role === "child"
            ? switchRow(
                t("link.showCheers", { buddy: nameOf(link) }),
                !loaded.cheersOff.has(link.id),
                (next) => toggleLocalSwitch(link.id, "cheersOff", next, () => setLinkCheersShown(db, link.id, next)),
              )
            : null}
          {choices.length > 0 ? (
            <View style={{ gap: 6 }}>
              {caption(t("link.cheer"))}
              {cheered ? (
                caption(sent === link.id ? t("cheer.sent") : t("cheer.sentToday"))
              ) : (
                <MirroredRow dir={dir} className="flex-wrap gap-2">
                  {choices.map((kind) => (
                    <Button
                      key={kind}
                      dir={dir}
                      size="sm"
                      variant="outline"
                      className="border border-warm-300 dark:border-neutral-700"
                      disabled={busy}
                      onPress={() => void cheer(link, kind)}
                      label={t(kind === "heard" ? "link.heard" : `link.cheer.${kind}`)}
                    />
                  ))}
                </MirroredRow>
              )}
            </View>
          ) : null}
          <MirroredRow dir={dir}>
            <Button
              dir={dir}
              size="sm"
              variant="ghost"
              disabled={busy}
              onPress={() => leave(link)}
              label={confirmLeave === link.id ? t("link.leaveConfirm") : t("link.leave")}
            />
          </MirroredRow>
        </View>
      </Card>
    );
  };

  return (
    <ResponsiveSheet open={open} onClose={close} maxWidth={520} maxHeight={720}>
      <OverlayHeader title={t("link.title")} onClose={close} dir={dir} showHandle />
      <OverlayBody contentContainerClassName="px-5 py-4" contentContainerStyle={{ gap: 14 }}>
        {loaded === null ? null : (
          <>
            {!loaded.child && userId === null ? (
              <View style={{ gap: 10 }}>
                {label(t("link.signIn"))}
                <Button
                  dir={dir}
                  onPress={() => {
                    close();
                    onSignIn();
                  }}
                  label={s.authLogin}
                />
              </View>
            ) : null}
            {loaded.stale && loaded.links.length > 0 ? caption(t("link.offline")) : null}
            {loaded.rare && loaded.links.length > 0 ? caption(t("set.linksRare")) : null}
            {loaded.links.map(linkCard)}
            {code ? (
              <Card elevation="mid" className="p-4" testID="link-code">
                <View style={{ gap: 6 }}>
                  {code.body === "childCode"
                    ? label(t("link.childCode", { code: code.code }), true)
                    : label(t("link.code", { code: code.code }), true)}
                  {code.body !== "childCode" ? caption(t(`link.${code.body}`)) : null}
                </View>
              </Card>
            ) : null}
            {offers ? (
              <View style={{ gap: 8 }}>
                {([
                  [offers.buddy, "link.inviteBuddy", () => void invite("buddy")],
                  [offers.teacher, "link.inviteTeacher", () => void invite("teacher")],
                  [offers.childDevice, "link.inviteChild", () => void invite("child_parent")],
                  [offers.childTeacher, "link.childTeacher", () => void childTeacher()],
                ] as const).map(([show, copyKey, onPress]) =>
                  show ? (
                    <Button
                      key={copyKey}
                      dir={dir}
                      variant="outline"
                      className="border border-warm-300 dark:border-neutral-700"
                      disabled={busy}
                      onPress={onPress}
                      label={t(copyKey)}
                    />
                  ) : null,
                )}
              </View>
            ) : null}
            {canJoin ? (
              <View style={{ gap: 8 }}>
                {label(loaded.child ? t("link.inviteParent") : t("link.join"), true)}
                <MirroredRow dir={dir} className="items-center gap-2">
                  <View style={{ flex: 1 }}>
                    <Input
                      dir="ltr"
                      value={typed}
                      onChangeText={(text) => setTyped(text.toUpperCase().slice(0, 10))}
                      placeholder={t("link.codeHint")}
                      accessibilityLabel={t("link.codeHint")}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={10}
                      onSubmitEditing={join}
                      testID="link-code-input"
                    />
                  </View>
                  <Button dir={dir} disabled={busy || typed.trim().length < 6} onPress={join} label={t("link.join")} />
                </MirroredRow>
              </View>
            ) : null}
            {error ? (
              <Text
                dir={dir}
                accessibilityLiveRegion="polite"
                className="text-red-600 dark:text-red-400"
                style={{ fontSize: 13 }}
              >
                {errorText(error)}
              </Text>
            ) : null}
          </>
        )}
      </OverlayBody>
    </ResponsiveSheet>
  );
}
