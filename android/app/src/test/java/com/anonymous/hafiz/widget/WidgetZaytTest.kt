package com.anonymous.hafiz.widget

import org.junit.Assert.assertEquals
import org.junit.Test

class WidgetZaytTest {
  private fun art(state: String, level: String, pose: String) = WidgetZayt.forEntry(
    WidgetEntry(
      startsAt = 0L, state = state, level = level, scene = "day", pose = pose,
      flame = "unlit", tier = 0, count = null, line = null, lineKey = false,
      note = null, later = null, laterChip = null, week = emptyList(), month = null,
      contentDescription = "", tap = "wird", lineTap = null, lineDescription = null,
    ),
  )

  @Test fun monthGoalKeepsItsMilestoneEvenWithAnOrdinaryDoneState() {
    assertEquals(WidgetZayt.MILESTONE, art("done", "none", "milestone"))
    assertEquals(WidgetZayt.DONE, art("done", "none", "shimmer_halo"))
  }

  @Test fun freshStartUsesTheWelcomeWaveAtBothOpenLevels() {
    for (level in listOf("calm", "steady")) {
      assertEquals(WidgetZayt.WELCOME, art("fresh_start", level, "wave"))
    }
  }

  @Test fun allProfilesUseTheSameDeadlineFacesEvenWithCalmReminderWording() {
    for ((pose, expected) in mapOf("worried" to WidgetZayt.WORRIED, "anxious" to WidgetZayt.ANXIOUS, "panicked" to WidgetZayt.PANICKED)) {
      assertEquals(expected, art("open_day", "steady", pose))
      assertEquals(expected, art("make_up", "calm", pose))
      assertEquals(expected, art("open_evening", "last", pose))
    }
  }

  @Test fun lastHourHoldsTheSameEagerDrawingWithoutMotion() {
    for (pose in listOf("eager", "lean_in", "bounce_up")) {
      assertEquals(pose, art("open_evening", "eager", pose).still, art("open_evening", "last", pose).still)
    }
  }

  @Test fun distinctPosesReachDistinctStillsAndMotionLayersWithinEachLevel() {
    for ((level, poses) in mapOf(
      "calm" to listOf("rest", "wave", "warm"),
      "steady" to listOf("warm", "open", "glow"),
      "eager" to listOf("eager", "bounce_up", "lean_in"),
    )) {
      val state = if (level == "eager") "open_evening" else "open_day"
      val variants = poses.map { art(state, level, it) }
      assertEquals(level, poses.size, variants.distinct().size)
      assertEquals(level, poses.size, variants.map { it.still }.distinct().size)
    }
    assertEquals(art("open_day", "steady", "glow"), art("open_day", "steady", "glow_halo"))
  }
}
