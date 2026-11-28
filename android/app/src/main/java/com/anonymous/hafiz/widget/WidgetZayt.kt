package com.anonymous.hafiz.widget

import android.view.View
import android.widget.RemoteViews
import com.anonymous.hafiz.R

/**
 * The artwork for a timeline entry. Ordinals select the corresponding child of hafiz_zayt_player.
 * The same vector sizes the player, supplies reduced motion and opens and closes each motion clip.
 */
internal enum class WidgetZayt(val still: Int, private val layerId: Int) {
  IDLE(R.drawable.hafiz_zayt_idle, R.id.zayt_layer_idle),
  IDLE_WAVE(R.drawable.hafiz_zayt_idle_wave, R.id.zayt_layer_idle_wave),
  WARM(R.drawable.hafiz_zayt_warm, R.id.zayt_layer_warm),
  WARM_WAVE(R.drawable.hafiz_zayt_warm_wave, R.id.zayt_layer_warm_wave),
  EAGER(R.drawable.hafiz_zayt_eager, R.id.zayt_layer_eager),
  LEAN_IN(R.drawable.hafiz_zayt_lean_in, R.id.zayt_layer_lean_in),
  READY(R.drawable.hafiz_zayt_ready, R.id.zayt_layer_ready),
  READY_SET(R.drawable.hafiz_zayt_ready_set, R.id.zayt_layer_ready_set),
  WELCOME(R.drawable.hafiz_zayt_welcome, R.id.zayt_layer_welcome),
  REST(R.drawable.hafiz_zayt_rest, R.id.zayt_layer_rest),
  DAY_OFF(R.drawable.hafiz_zayt_rest, R.id.zayt_layer_day_off),
  DONE(R.drawable.hafiz_zayt_done, R.id.zayt_layer_done),
  HOP(R.drawable.hafiz_zayt_done, R.id.zayt_layer_hop),
  MILESTONE(R.drawable.hafiz_zayt_milestone, R.id.zayt_layer_milestone),
  TURN(R.drawable.hafiz_zayt_milestone, R.id.zayt_layer_turn);

  val celebration: WidgetZayt?
    get() = when (this) {
      DONE -> HOP
      MILESTONE -> TURN
      else -> null
    }

  fun bind(views: RemoteViews, motion: WidgetRenderer.Motion) {
    views.setImageViewResource(R.id.widget_zayt, still)
    val moving = motion != WidgetRenderer.Motion.NONE
    if (moving) {
      val frame = if (motion == WidgetRenderer.Motion.CELEBRATE) celebration ?: this else this
      views.setDisplayedChild(R.id.widget_motion, frame.ordinal)
      // Only an actual enabled-state change starts the entrance animator. A full re-publication
      // still describes every layer, so a fresh host and a reused host select the same character.
      for (layer in entries) views.setBoolean(layer.layerId, "setEnabled", layer == frame)
    }
    views.setViewVisibility(R.id.widget_motion, if (moving) View.VISIBLE else View.GONE)
    views.setViewVisibility(R.id.widget_zayt, if (moving) View.INVISIBLE else View.VISIBLE)
  }

  companion object {
    fun forEntry(entry: WidgetEntry): WidgetZayt = when (entry.state) {
      "begin", "fresh_start", "welcome" -> WELCOME
      "done", "earn_back_done" -> DONE
      "milestone" -> MILESTONE
      "rest", "paused" -> REST
      "day_off", "kept" -> DAY_OFF
      "safe" -> IDLE
      else -> openDay(entry)
    }

    private fun openDay(entry: WidgetEntry): WidgetZayt {
      // Keep the published daily variation, including v2 pose names from before the vector player.
      val pose = entry.pose?.removeSuffix("_halo")
      return when (entry.urgency) {
        "last" -> if (pose == "frantic" || pose == "antsy") READY_SET else READY
        "nudge", "urgent", "critical", "eager" -> when (pose) {
          "warm", "fretful", "nervous", "lean_in" -> LEAN_IN
          else -> EAGER
        }
        "steady" -> if (pose == "wave" || pose == "open") WARM_WAVE else WARM
        "rest" -> REST
        else -> if (pose == "wave") IDLE_WAVE else IDLE
      }
    }
  }
}
