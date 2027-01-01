package com.anonymous.hafiz.widget

import android.view.View
import android.widget.RemoteViews
import com.anonymous.hafiz.R

/**
 * The artwork for a timeline entry. Ordinals select the corresponding child of hafiz_zayt_player.
 * The full-size render sizes the player and covers reduced motion. The launcher uses compact frames.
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
  TURN(R.drawable.hafiz_zayt_milestone, R.id.zayt_layer_turn),
  // A grace-stake evening stays eager in its last hour, still (engagement 4.3, P-09).
  EAGER_STILL(R.drawable.hafiz_zayt_eager, R.id.zayt_layer_eager_still),
  IDLE_WARM(R.drawable.hafiz_zayt_warm, R.id.zayt_layer_idle_warm),
  GLOW(R.drawable.hafiz_zayt_glow, R.id.zayt_layer_glow),
  BOUNCE_UP(R.drawable.hafiz_zayt_bounce_up, R.id.zayt_layer_bounce_up),
  LEAN_IN_STILL(R.drawable.hafiz_zayt_lean_in, R.id.zayt_layer_lean_in_still),
  BOUNCE_UP_STILL(R.drawable.hafiz_zayt_bounce_up, R.id.zayt_layer_bounce_up_still),
  WORRIED(R.drawable.hafiz_zayt_worried, R.id.zayt_layer_worried),
  ANXIOUS(R.drawable.hafiz_zayt_anxious, R.id.zayt_layer_anxious),
  PANICKED(R.drawable.hafiz_zayt_panicked, R.id.zayt_layer_panicked),
  BASHFUL(R.drawable.hafiz_zayt_bashful, R.id.zayt_layer_bashful),
  BALANCE(R.drawable.hafiz_zayt_balance, R.id.zayt_layer_balance),
  PROUD(R.drawable.hafiz_zayt_proud, R.id.zayt_layer_proud),
  CHERISH(R.drawable.hafiz_zayt_cherish, R.id.zayt_layer_cherish),
  BEAMING(R.drawable.hafiz_zayt_beaming, R.id.zayt_layer_beaming),
  WISTFUL(R.drawable.hafiz_zayt_wistful, R.id.zayt_layer_wistful),
  STARTLED(R.drawable.hafiz_zayt_startled, R.id.zayt_layer_startled),
  FLUSTERED(R.drawable.hafiz_zayt_flustered, R.id.zayt_layer_flustered),
  HOP_PROUD(R.drawable.hafiz_zayt_proud, R.id.zayt_layer_hop_proud),
  HOP_CHERISH(R.drawable.hafiz_zayt_cherish, R.id.zayt_layer_hop_cherish),
  HOP_BEAMING(R.drawable.hafiz_zayt_beaming, R.id.zayt_layer_hop_beaming),
  PLAYFUL(R.drawable.hafiz_zayt_playful, R.id.zayt_layer_playful),
  DROOPY(R.drawable.hafiz_zayt_droopy, R.id.zayt_layer_droopy),
  PEEKING(R.drawable.hafiz_zayt_peeking, R.id.zayt_layer_peeking),
  UNEASY(R.drawable.hafiz_zayt_uneasy, R.id.zayt_layer_uneasy),
  HOURGLASS(R.drawable.hafiz_zayt_hourglass, R.id.zayt_layer_hourglass),
  BRACED(R.drawable.hafiz_zayt_braced, R.id.zayt_layer_braced),
  JOLTED(R.drawable.hafiz_zayt_jolted, R.id.zayt_layer_jolted),
  DASHING(R.drawable.hafiz_zayt_dashing, R.id.zayt_layer_dashing),
  FRAZZLED(R.drawable.hafiz_zayt_frazzled, R.id.zayt_layer_frazzled);

  val celebration: WidgetZayt?
    get() = when (this) {
      DONE -> HOP
      PROUD -> HOP_PROUD
      CHERISH -> HOP_CHERISH
      BEAMING -> HOP_BEAMING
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
    /**
     * Engagement 4.2 to 4.4: the state picks the set and the level its motion. Deadline expressions follow the same
     * 3D model, while the ordinary last-hour poses stay still. JavaScript names the day's pose inside
     * the set, and the pose picks the variant here; a night halo draws the same figure.
     */
    fun forEntry(entry: WidgetEntry): WidgetZayt = when (entry.state) {
      "welcome", "fresh_start" -> WELCOME
      // Filling the month ring keeps the done state and changes only the pose.
      "done" -> completion(entry.pose)
      "earn_back_done", "safe" -> DONE
      "milestone" -> MILESTONE
      "rest" -> REST
      "day_off" -> DAY_OFF
      else -> openDay(entry)
    }

    private fun completion(pose: String?): WidgetZayt = when (pose) {
      "milestone" -> MILESTONE
      "proud" -> PROUD
      "cherish" -> CHERISH
      "beaming" -> BEAMING
      else -> DONE
    }

    private fun openDay(entry: WidgetEntry): WidgetZayt {
      val pose = entry.pose?.removeSuffix("_halo")
      when (pose) {
        "bashful" -> return BASHFUL
        "balance" -> return BALANCE
        "open" -> return WARM_WAVE
        "glow" -> return GLOW
        "hopeful" -> return IDLE
        "curious" -> return IDLE_WAVE
        "sleepy" -> return REST
        "wistful" -> return WISTFUL
        "startled" -> return STARTLED
        "flustered" -> return FLUSTERED
        "playful" -> return PLAYFUL
        "droopy" -> return DROOPY
        "peeking" -> return PEEKING
        "uneasy" -> return UNEASY
        "hourglass" -> return HOURGLASS
        "braced" -> return BRACED
        "jolted" -> return JOLTED
        "dashing" -> return DASHING
        "frazzled" -> return FRAZZLED
        "worried" -> return WORRIED
        "anxious" -> return ANXIOUS
        "panicked" -> return PANICKED
      }
      if (entry.state == "begin" && pose == "wave") return WELCOME
      return when (entry.level) {
        "last" -> when (pose) {
          "ready" -> READY
          "antsy" -> READY_SET
          "lean_in" -> LEAN_IN_STILL
          "bounce_up" -> BOUNCE_UP_STILL
          else -> EAGER_STILL
        }
        "eager" -> when (pose) {
          "lean_in" -> LEAN_IN
          "bounce_up" -> BOUNCE_UP
          else -> EAGER
        }
        "steady" -> when (pose) {
          "wave" -> WARM_WAVE
          else -> WARM
        }
        "rest" -> REST
        else -> when (pose) {
          "wave" -> IDLE_WAVE
          "warm" -> IDLE_WARM
          else -> IDLE
        }
      }
    }
  }
}
