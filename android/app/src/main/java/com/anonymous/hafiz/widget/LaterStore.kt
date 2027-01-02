package com.anonymous.hafiz.widget

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One way Later can land: a prayer point, or a fallback mark with the fallback's text. */
data class LaterChoice(
  val at: Long,
  val title: String,
  val body: String,
  val templateId: String,
  val contentKey: String,
  /** w.note.laterSet with this time, for the widget. */
  val label: String,
  val prayer: String?,
  val largeIcon: String?,
  val publicTitle: String?,
  val zaytLanguage: String?,
  /** OS ids of today's reminders the caps drop once this Later is planned (3.5). */
  val drops: List<String>,
)

/**
 * Engagement 2.8.1, D-40: what the native Later needs while Hafiz is closed. JavaScript writes today's
 * offer at each replan (lib/notifications/later-offer.ts): the prayer points still ahead and the
 * fallback's 5-minute marks, each with the Later reminder's pre-rendered text, its content key and the
 * reminders the caps drop for it. HafizLaterReceiver takes one point from it and logs what it
 * scheduled here, for the next JavaScript run to reconcile into notification_log. The presentation
 * gate lives in its own preferences file, which the expo-notifications patch reads.
 *
 * Writes are synchronized, so a tap, a render and a JavaScript write never race. HafizLaterReceiver
 * takes a Later on its own thread rather than the WidgetWork executor, so the alarm is set before any
 * queued widget render runs.
 */
object LaterStore {
  private const val PREFS = "hafiz_later"
  private const val GATE_PREFS = "hafiz_notif_gate"
  private const val OFFER = "offer"
  private const val USED_DAY = "usedDay"
  private const val SET = "set"
  private const val LOG = "log"
  private const val FALLBACK_MS = 2 * 3_600_000L
  /** A fallback moved up to the make-up limit still comes at least 30 minutes after the tap. */
  private const val MIN_LEAD_MS = 30 * 60_000L
  private const val DAY_MS = 86_400_000L

  const val TYPE = "remind_later"
  const val CHANNEL_ID = "wird-reminders"

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun parse(text: String): JSONObject? = try {
    JSONObject(text)
  } catch (_: Exception) {
    null
  }

  private fun parseArray(text: String?): JSONArray? = try {
    text?.let { JSONArray(it) }
  } catch (_: Exception) {
    null
  }

  /**
   * A freshly tapped Later keeps its native label until JavaScript acknowledges that receipt.
   * A replan can then localize or clear the label even after a wall-clock correction.
   */
  @Synchronized
  fun saveOffer(context: Context, json: String?, readAt: Long) {
    val prefs = prefs(context)
    val editor = prefs.edit()
    val set = prefs.getString(SET, null)?.let { parse(it) }
    val offer = json?.let { parse(it) }
    if (offer == null) editor.remove(OFFER) else editor.putString(OFFER, json)
    val tappedAt = set?.optLong("tappedAt", 0L) ?: 0L
    val entries = parseArray(prefs.getString(LOG, "[]"))
    val unacknowledged = when {
      tappedAt == 0L -> false
      // A damaged journal cannot establish acknowledgement. Keep the old conservative cutoff.
      entries == null -> tappedAt > readAt
      else -> (0 until entries.length()).any { index ->
        val entry = entries.optJSONObject(index)
        entry != null && entry.optLong("tappedAt") == tappedAt && entry.optLong("at") == set?.optLong("at")
      }
    }
    if (!unacknowledged) {
      val waiting = offer?.optJSONObject("waiting")
      if (offer != null) settleGate(context, offer, waiting)
      if (waiting == null) editor.remove(SET) else editor.putString(SET, waiting.put("tappedAt", 0L).toString())
    }
    editor.apply()
  }

  /**
   * A tap raises today's gate; the replan that has seen the tap owns it from then on. While the plan
   * keeps the Later the gate ends no later than the Later + gateMs; once the plan drops it (Later
   * turned off, reminders off and on, a changed streak state, the day done) the gate goes, so it never
   * holds a reminder JavaScript planned again. A Later planned in JavaScript gets no gate here.
   */
  private fun settleGate(context: Context, offer: JSONObject, waiting: JSONObject?) {
    val date = offer.optString("date").takeIf { it.isNotEmpty() } ?: return
    val key = "wird:$date"
    val gates = context.getSharedPreferences(GATE_PREFS, Context.MODE_PRIVATE)
    val held = gates.getLong(key, 0L)
    if (held == 0L) return
    val bound = if (waiting == null) 0L else waiting.optLong("at") + offer.optLong("gateMs", 30 * 60_000L)
    if (bound <= 0L) gates.edit().remove(key).apply()
    else if (held > bound) gates.edit().putLong(key, bound).apply()
  }

  private fun offer(context: Context, now: Long): JSONObject? {
    val offer = prefs(context).getString(OFFER, null)?.let { parse(it) } ?: return null
    if (offer.optInt("version") != 1) return null
    if (now < offer.optLong("from") || now >= offer.optLong("until")) return null
    // One Later a day: the receiver already used today's offer.
    if (prefs(context).getLong(USED_DAY, 0L) == offer.optLong("from")) return null
    return offer
  }

  private fun strings(array: JSONArray?): List<String> =
    if (array == null) emptyList() else (0 until array.length()).map { array.getString(it) }

  private fun optText(json: JSONObject, key: String): String? =
    if (json.isNull(key)) null else json.optString(key, "").takeIf { it.isNotEmpty() }

  /**
   * STR-07: while yesterday's make-up is open at `now`, the latest instant a Later may land (the
   * cutoff − 30 min, lib/notifications/later.ts laterMakeUpLimit), else no limit.
   */
  private fun makeUpLimit(offer: JSONObject, now: Long): Long {
    val makeUp = offer.optJSONObject("makeUp") ?: return Long.MAX_VALUE
    return if (now < makeUp.optLong("until")) makeUp.optLong("latest") else Long.MAX_VALUE
  }

  /**
   * 2.8.1: the next prayer point after now, else the first fallback mark at least two hours away.
   * While the make-up is open nothing lands after its limit: the fallback is then the last mark up to
   * the limit at least 30 minutes away, the same rule as laterPointAt.
   */
  fun choose(offer: JSONObject, now: Long): LaterChoice? {
    val limit = makeUpLimit(offer, now)
    val points = offer.optJSONArray("points") ?: JSONArray()
    for (index in 0 until points.length()) {
      val point = points.getJSONObject(index)
      val at = point.getLong("at")
      if (at <= now || at > limit) continue
      return LaterChoice(
        at, point.getString("title"), point.getString("body"), point.getString("templateId"), point.getString("key"),
        point.getString("label"), optText(point, "prayer"), optText(point, "largeIcon"), optText(point, "publicTitle"),
        optText(point, "zaytLanguage"), strings(point.optJSONArray("drops")),
      )
    }
    val fallback = offer.optJSONObject("fallback") ?: return null
    val marks = fallback.optJSONArray("marks") ?: return null
    var mark: JSONObject? = null
    for (index in 0 until marks.length()) {
      val candidate = marks.getJSONObject(index)
      if (candidate.getLong("at") >= now + FALLBACK_MS) {
        mark = candidate
        break
      }
    }
    if (limit != Long.MAX_VALUE && (mark == null || mark.getLong("at") > limit)) {
      mark = null
      for (index in marks.length() - 1 downTo 0) {
        val candidate = marks.getJSONObject(index)
        val at = candidate.getLong("at")
        if (at > limit) continue
        if (at >= now + MIN_LEAD_MS) mark = candidate
        break
      }
    }
    val chosen = mark ?: return null
    return LaterChoice(
      chosen.getLong("at"), fallback.getString("title"), fallback.getString("body"), fallback.getString("templateId"),
      chosen.getString("key"), chosen.getString("label"), null, optText(fallback, "largeIcon"), optText(fallback, "publicTitle"),
      optText(fallback, "zaytLanguage"), strings(fallback.optJSONArray("drops")),
    )
  }

  /** The last instant a tap still finds a point, so the chip leaves the widget then. */
  private fun availableUntil(offer: JSONObject): Long {
    var until = 0L
    val points = offer.optJSONArray("points") ?: JSONArray()
    for (index in 0 until points.length()) until = maxOf(until, points.getJSONObject(index).getLong("at") - 1)
    val marks = offer.optJSONObject("fallback")?.optJSONArray("marks")
    if (marks != null && marks.length() > 0) {
      until = maxOf(until, marks.getJSONObject(marks.length() - 1).getLong("at") - FALLBACK_MS)
    }
    return until
  }

  /** What the wide widget shows in its Later place now: the note of a Later set, the chip, or nothing. */
  data class WidgetLater(val label: String?, val chip: Boolean, val boundary: Long?)

  fun widgetLater(context: Context, now: Long): WidgetLater {
    val set = prefs(context).getString(SET, null)?.let { parse(it) }
    if (set != null && now < set.optLong("at") && now >= set.optLong("from") && now < set.optLong("until")) {
      // With Show numbers off the note is empty (WIDGET-07): the place stays empty until the Later.
      return WidgetLater(set.optString("label").takeIf { it.isNotEmpty() }, false, set.optLong("at"))
    }
    val offer = offer(context, now) ?: return WidgetLater(null, false, null)
    if (choose(offer, now) == null) {
      // Late in the make-up window no point fits before its limit; after the cutoff the day's points apply again.
      val until = offer.optJSONObject("makeUp")?.optLong("until")?.takeIf { it > now }
      return WidgetLater(null, false, until)
    }
    return WidgetLater(null, true, minOf(availableUntil(offer) + 1, offer.optLong("until")))
  }

  /** The Later reminder the receiver is about to schedule. */
  data class Taken(val choice: LaterChoice, val data: JSONObject, val osId: String, val logId: String)

  /**
   * Takes today's Later for a tap at `now`, or null when none is offered: none written, another day,
   * already used, past every point, or a notification from another date. Marks the day used and
   * writes the gate, the widget's note and the log entry. The caller schedules the request.
   */
  @Synchronized
  fun take(context: Context, now: Long, source: String, notificationDate: String?, fromLogId: String?, postedAt: Long?): Taken? {
    val offer = offer(context, now) ?: return null
    val date = offer.getString("date")
    if (notificationDate != null && notificationDate != date) return null
    val choice = choose(offer, now) ?: return null
    val osId = java.util.UUID.randomUUID().toString()
    val logId = java.util.UUID.randomUUID().toString()
    val data = JSONObject().apply {
      put("source", "hafiz-reminder")
      put("logId", logId)
      put("type", TYPE)
      put("localDate", date)
      put("route", "wird")
      put("at", choice.at)
      put("contentKey", choice.contentKey)
      // 2.8.1: the Later reminder carries no gate, so the gate it writes never holds it back.
      choice.largeIcon?.let { put("largeIcon", it) }
      choice.zaytLanguage?.let { put("zaytLanguage", it) }
      choice.publicTitle?.let {
        put("sensitive", true)
        put("publicTitle", it)
      }
      // 3.18 set.lockText: kept off a secure lock screen, like every reminder JavaScript schedules then.
      if (offer.optBoolean("lockHidden", false)) put("lockHidden", true)
    }
    val entry = JSONObject().apply {
      put("logId", logId)
      put("osId", osId)
      put("at", choice.at)
      put("date", date)
      put("templateId", choice.templateId)
      put("fingerprint", offer.optString("fingerprint"))
      choice.prayer?.let { put("prayer", it) }
      put("language", offer.optString("language"))
      put("source", source)
      put("tappedAt", now)
      fromLogId?.let { put("fromLogId", it) }
      postedAt?.let { put("postedAt", it) }
      // GR1-02: the reminders the receiver removes for this Later, so JavaScript records them as
      // cancelled rather than finding them lost or delivered.
      put("drops", JSONArray(choice.drops))
    }
    val prefs = prefs(context)
    val log = parseArray(prefs.getString(LOG, null)) ?: JSONArray()
    log.put(entry)
    val set = JSONObject().apply {
      put("from", offer.optLong("from"))
      put("until", offer.optLong("until"))
      put("at", choice.at)
      put("label", choice.label)
      put("tappedAt", now)
    }
    prefs.edit()
      .putLong(USED_DAY, offer.optLong("from"))
      .putString(LOG, log.toString())
      .putString(SET, set.toString())
      .commit()
    raiseGate(context, "wird:$date", choice.at + offer.optLong("gateMs", 30 * 60_000L), now)
    return Taken(choice, data, osId, logId)
  }

  /**
   * A reminder's first post time, logged before the receiver reposts it without its Later button, as
   * a `posted` entry JavaScript reconciles (later-offer.ts parseLaterLog).
   */
  @Synchronized
  fun notePosted(context: Context, fromLogId: String, postedAt: Long) {
    val prefs = prefs(context)
    val log = parseArray(prefs.getString(LOG, null)) ?: JSONArray()
    log.put(JSONObject().apply {
      put("logId", java.util.UUID.randomUUID().toString())
      put("kind", "posted")
      put("fromLogId", fromLogId)
      put("postedAt", postedAt)
    })
    prefs.edit().putString(LOG, log.toString()).commit()
  }

  /** The receiver's log, oldest first, as JSON. */
  fun readLog(context: Context): String = prefs(context).getString(LOG, null) ?: "[]"

  /** Removes the entries JavaScript reconciled. */
  @Synchronized
  fun ackLog(context: Context, logIds: Set<String>) {
    val prefs = prefs(context)
    val log = parseArray(prefs.getString(LOG, null)) ?: return
    val kept = JSONArray()
    for (index in 0 until log.length()) {
      val entry = log.optJSONObject(index) ?: continue
      if (entry.optString("logId") !in logIds) kept.put(entry)
    }
    prefs.edit().putString(LOG, kept.toString()).commit()
  }

  /** Day coverage is reversible. A Later tap has its own cutoff under the reminder's gate key. */
  fun setDayCoverage(context: Context, date: String, until: Long, allowMakeUp: Boolean) {
    val prefs = context.getSharedPreferences(GATE_PREFS, Context.MODE_PRIVATE)
    val editor = prefs.edit()
    for ((name, value) in prefs.all) {
      if (value is Long && value < System.currentTimeMillis() - DAY_MS) editor.remove(name)
    }
    if (until > 0) editor.putLong("covered:$date", until) else editor.remove("covered:$date")
    if (until > 0 && !allowMakeUp) editor.putLong("coveredMakeUp:$date", until) else editor.remove("coveredMakeUp:$date")
    editor.apply()
  }

  private fun raiseGate(context: Context, key: String, until: Long, now: Long = System.currentTimeMillis()) {
    val gates = context.getSharedPreferences(GATE_PREFS, Context.MODE_PRIVATE)
    val editor = gates.edit()
    for ((name, value) in gates.all) if (value is Long && value < now - DAY_MS) editor.remove(name)
    if (gates.getLong(key, 0L) < until) editor.putLong(key, until)
    editor.commit()
  }
}
