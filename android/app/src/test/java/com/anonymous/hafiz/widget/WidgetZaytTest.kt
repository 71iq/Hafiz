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

  @Test fun completionReactionKeepsTheOneShotWithoutChangingTheReviewLeftPose() {
    for (pose in listOf("proud", "beaming", "cherish")) {
      val reaction = art("done", "none", pose)
      assertEquals(pose.uppercase(), reaction.name)
      assertEquals("HOP_" + reaction.name, reaction.celebration?.name)
      assertEquals(reaction.still, reaction.celebration?.still)
      assertEquals(WidgetZayt.DONE, art("safe", "none", pose))
    }
  }

  @Test fun firstSittingsAndTheNextInvitationHaveDistinctDrawings() {
    for ((pose, expected) in mapOf(
      "bashful" to WidgetZayt.BASHFUL, "wave" to WidgetZayt.WELCOME, "curious" to WidgetZayt.IDLE_WAVE,
      "hopeful" to WidgetZayt.IDLE, "sleepy" to WidgetZayt.REST,
    )) assertEquals(expected, art("begin", "calm", pose))
    assertEquals(WidgetZayt.BALANCE, art("open_day", "calm", "balance"))
  }

  @Test fun deadlineFacesRespectThePoseInThePublishedTimeline() {
    for ((pose, expected) in mapOf("worried" to WidgetZayt.WORRIED, "anxious" to WidgetZayt.ANXIOUS, "panicked" to WidgetZayt.PANICKED,
      "wistful" to WidgetZayt.WISTFUL, "startled" to WidgetZayt.STARTLED, "flustered" to WidgetZayt.FLUSTERED,
      "droopy" to WidgetZayt.DROOPY,
      "peeking" to WidgetZayt.PEEKING,
      "uneasy" to WidgetZayt.UNEASY,
      "hourglass" to WidgetZayt.HOURGLASS,
      "braced" to WidgetZayt.BRACED,
      "jolted" to WidgetZayt.JOLTED,
      "dashing" to WidgetZayt.DASHING,
      "frazzled" to WidgetZayt.FRAZZLED)) {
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
      "calm" to listOf("rest", "wave", "warm", "open", "glow", "bashful", "balance", "playful"),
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
