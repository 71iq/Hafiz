package com.anonymous.hafiz.widget

import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class GroveSkyTest {
  private val zone = TimeZone.getTimeZone("Asia/Kathmandu")
  private val midnight = 1_767_204_900_000L // 2026-01-01 00:00 in Nepal
  private fun at(minute: Int) = midnight + minute * 60_000L
  private val day = WidgetDaylight(midnight, 7, 18)
  private val entry = WidgetEntry(
    startsAt = midnight, state = "open_day", level = "calm", scene = "day", pose = "warm",
    flame = "unlit", tier = 0, count = null, line = null, lineKey = false,
    note = null, later = null, laterChip = null, week = emptyList(), month = null,
    contentDescription = "", tap = "wird", lineTap = null, lineDescription = null,
  )
  private val timeline = WidgetTimeline(
    midnight, at(1440), zone.id, "en", false, null, listOf(entry), listOf(day),
  )

  @Test fun allLocalHoursAndTwilightHalfHoursKeepTheSameEntry() {
    val starts = (0 until 1440 step 60).toList() + listOf(390, 450, 1050, 1110)
    val ordered = starts.sorted() + 1440
    val frames = ordered.zipWithNext().map { (minute, end) ->
      val actual = WidgetSelector.select(timeline, at(minute) + 1234, zone) as WidgetSelection.Entry
      assertSame(entry, actual.entry)
      assertEquals(at(end), actual.nextBoundary)
      actual.sky!!
    }
    for (wide in listOf(true, false)) for (dark in listOf(true, false)) {
      for (gold in listOf(true, false)) {
        val ids = frames.map { it.copy(gold = gold).image(wide, dark) }
        assertEquals(28, ids.toSet().size)
        val short = frames.map { it.copy(gold = gold).image(true, dark, compact = true) }
        assertEquals(28, short.toSet().size)
      }
    }
  }

  @Test fun aDelayedRefreshUsesTodaysTimetableAndRespectsEarlierDeadlines() {
    val shifted = day.copy(sunriseHour = 6, sunsetHour = 20)
    val next = entry.copy(startsAt = at(371), pose = "hopeful")
    val t = timeline.copy(entries = listOf(entry, next), daylight = listOf(shifted))
    val before = WidgetSelector.select(t, at(369), zone) as WidgetSelection.Entry
    assertEquals(at(371), before.nextBoundary)
    assertEquals(0, before.sky!!.frame)
    val after = WidgetSelector.select(t, at(1191), zone) as WidgetSelection.Entry
    assertSame(next, after.entry)
    assertEquals(23, after.sky!!.frame)
    assertEquals(at(1200), after.nextBoundary)
    assertFalse(GroveSky.at(listOf(shifted), at(1200), zone, entry)!!.daylight)
    assertTrue(GroveSky.at(listOf(shifted), at(1200), zone, entry.copy(state = "done"))!!.gold)
  }

  @Test fun disabledAndRestDayCardsDoNotRequestHourlyRefreshes() {
    for (plain in listOf(entry.copy(pose = null), entry.copy(state = "day_off"))) {
      val t = timeline.copy(entries = listOf(plain))
      val result = WidgetSelector.select(t, at(764), zone) as WidgetSelection.Entry
      assertNull(result.sky)
      assertEquals(t.expiresAt, result.nextBoundary)
    }
    assertTrue(WidgetSelector.select(timeline, at(1440), zone) is WidgetSelection.Neutral)
    assertTrue(WidgetSelector.select(timeline, at(360), TimeZone.getTimeZone("UTC")) is WidgetSelection.Neutral)
  }

  @Test fun theMoonKeepsOneArcAcrossTwoDifferentDates() {
    val days = listOf(day, WidgetDaylight(at(1440), 7, 19))
    val start = GroveSky.at(days, at(23 * 60), zone, entry)!!
    val next = GroveSky.at(days, at(1440), zone, entry)!!
    assertTrue(next.frame > start.frame)
    val early = listOf(day, WidgetDaylight(at(1440), 5, 17))
    val evening = GroveSky.at(early, at(23 * 60), zone, entry)!!
    val morning = GroveSky.at(early, at(1440), zone, entry)!!
    assertTrue(morning.frame > evening.frame)
    assertTrue(evening.frame > start.frame)
  }

  @Test fun realClockChangesSkipOrRepeatTheLocalHour() {
    val newYork = TimeZone.getTimeZone("America/New_York")
    for (instant in listOf(1_772_953_200_000L, 1_793_512_800_000L)) {
      val before = GroveSky.at(listOf(day), instant - 1, newYork, entry)!!
      val after = GroveSky.at(listOf(day), instant, newYork, entry)!!
      assertEquals(instant, before.nextAt)
      assertEquals(instant + 3_600_000, after.nextAt)
      val repeated = newYork.getOffset(instant) < newYork.getOffset(instant - 1)
      assertEquals(repeated, before.frame == after.frame)
    }
  }
}
