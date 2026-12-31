package com.anonymous.hafiz.widget

import android.graphics.Color
import com.anonymous.hafiz.R

/** Resources and ink colors for the widget's scenes, flame and week row. */
object WidgetArt {
  /**
   * Text colors per scene from the studio export's manifest, measured against the text areas of both
   * crops: at least 7.6:1 for the primary ink and 4.7:1 for the secondary. `lit` is the count once
   * today counts, in the flame's color family; the digits are large and bold, so it needs 3:1.
   */
  data class Ink(val primary: Int, val secondary: Int, val lit: Int) {
    /** Light text on a dark sky; picks the white-outlined ember frames. */
    val light: Boolean get() = Color.luminance(primary) > 0.5f
  }

  private fun color(hex: String): Int = Color.parseColor(hex)

  fun ink(scene: String): Ink =
    when (scene) {
      "dawn" -> Ink(color("#182C30"), color("#293E3E"), color("#9A3412"))
      "morning" -> Ink(color("#173039"), color("#263E40"), color("#9A3412"))
      "golden" -> Ink(color("#34251C"), color("#473327"), color("#9A3412"))
      "dusk" -> Ink(color("#FFF9EF"), color("#F9E9EA"), color("#FFC94D"))
      "night" -> Ink(color("#FFF9ED"), color("#F2EAF7"), color("#FFC94D"))
      "midnight" -> Ink(color("#FFFAED"), color("#D6DBEA"), color("#FFC94D"))
      "sunrise" -> Ink(color("#32232F"), color("#44333C"), color("#9A3412"))
      "radiant_high", "radiant_late", "radiant" -> Ink(color("#342B19"), color("#443723"), color("#9A3412"))
      "radiant_night" -> Ink(color("#FFF8E5"), color("#F4E6D1"), color("#FFC94D"))
      "milestone" -> Ink(color("#302317"), color("#44321F"), color("#9A3412"))
      "calm" -> Ink(color("#272D3A"), color("#373D49"), color("#9A3412"))
      "dawn_rose" -> Ink(color("#34232B"), color("#50313C"), color("#9A3412"))
      else -> Ink(color("#142D35"), color("#203E45"), color("#9A3412"))
    }

  /**
   * PHONE-2 G3: the sky a phone in night mode shows for a scene. A done, safe or milestone day keeps
   * its gold as the gold night; every other light sky, the make-up dawns included, turns to night,
   * and the dark skies (dusk, night, midnight) stay. Zayt, the line and the lamp still carry the level.
   */
  fun nightScene(scene: String): String =
    when (scene) {
      "radiant", "radiant_high", "radiant_late", "radiant_night", "milestone" -> "radiant_night"
      "dusk", "midnight" -> scene
      else -> "night"
    }

  // Artwork only. Dim daylight uses the existing night ink and prop contrast.
  fun darkImage(scene: String, wide: Boolean): Int =
    when (scene) {
      "dawn", "dawn_rose" -> if (wide) R.drawable.hafiz_widget_scene_dim_dawn_wide else R.drawable.hafiz_widget_scene_dim_dawn_sq
      "sunrise", "morning" -> if (wide) R.drawable.hafiz_widget_scene_dim_morning_wide else R.drawable.hafiz_widget_scene_dim_morning_sq
      "day" -> if (wide) R.drawable.hafiz_widget_scene_dim_day_wide else R.drawable.hafiz_widget_scene_dim_day_sq
      "golden" -> if (wide) R.drawable.hafiz_widget_scene_dim_golden_wide else R.drawable.hafiz_widget_scene_dim_golden_sq
      "radiant_high" -> if (wide) R.drawable.hafiz_widget_scene_dim_radiant_high_wide else R.drawable.hafiz_widget_scene_dim_radiant_high_sq
      "radiant_late" -> if (wide) R.drawable.hafiz_widget_scene_dim_radiant_late_wide else R.drawable.hafiz_widget_scene_dim_radiant_late_sq
      else -> scene(nightScene(scene), wide)
    }

  fun scene(scene: String, wide: Boolean): Int =
    when (scene) {
      "dawn" -> if (wide) R.drawable.hafiz_widget_scene_dawn_wide else R.drawable.hafiz_widget_scene_dawn_sq
      "morning" -> if (wide) R.drawable.hafiz_widget_scene_morning_wide else R.drawable.hafiz_widget_scene_morning_sq
      "golden" -> if (wide) R.drawable.hafiz_widget_scene_golden_wide else R.drawable.hafiz_widget_scene_golden_sq
      "dusk" -> if (wide) R.drawable.hafiz_widget_scene_dusk_wide else R.drawable.hafiz_widget_scene_dusk_sq
      "night" -> if (wide) R.drawable.hafiz_widget_scene_night_wide else R.drawable.hafiz_widget_scene_night_sq
      "midnight" -> if (wide) R.drawable.hafiz_widget_scene_midnight_wide else R.drawable.hafiz_widget_scene_midnight_sq
      "sunrise" -> if (wide) R.drawable.hafiz_widget_scene_sunrise_wide else R.drawable.hafiz_widget_scene_sunrise_sq
      "radiant_high" -> if (wide) R.drawable.hafiz_widget_scene_radiant_high_wide else R.drawable.hafiz_widget_scene_radiant_high_sq
      "radiant_late" -> if (wide) R.drawable.hafiz_widget_scene_radiant_late_wide else R.drawable.hafiz_widget_scene_radiant_late_sq
      "radiant" -> if (wide) R.drawable.hafiz_widget_scene_radiant_wide else R.drawable.hafiz_widget_scene_radiant_sq
      "radiant_night" -> if (wide) R.drawable.hafiz_widget_scene_radiant_night_wide else R.drawable.hafiz_widget_scene_radiant_night_sq
      "milestone" -> if (wide) R.drawable.hafiz_widget_scene_milestone_wide else R.drawable.hafiz_widget_scene_milestone_sq
      "calm" -> if (wide) R.drawable.hafiz_widget_scene_calm_wide else R.drawable.hafiz_widget_scene_calm_sq
      "dawn_rose" -> if (wide) R.drawable.hafiz_widget_scene_dawn_rose_wide else R.drawable.hafiz_widget_scene_dawn_rose_sq
      else -> if (wide) R.drawable.hafiz_widget_scene_day_wide else R.drawable.hafiz_widget_scene_day_sq
    }

  /**
   * The ember frames' outline: white on dark skies and cards, dark on light ones, and the System
   * theme's own text color on its plain card, which follows the launcher's day or night.
   */
  enum class Outline { LIGHT, DARK, SYSTEM }

  /**
   * Engagement 4.2: the evening glow of a stake evening (eager and last), still: no pulse, so the
   * lamp never counts down (D-60). The drawables carry their own outline colors.
   */
  fun glow(outline: Outline): Int =
    when (outline) {
      Outline.LIGHT -> R.drawable.hafiz_widget_flame_ember_light_bright
      Outline.DARK -> R.drawable.hafiz_widget_flame_ember_dark_bright
      Outline.SYSTEM -> R.drawable.hafiz_widget_flame_ember_system_bright
    }

  /**
   * Engagement 5.9: the scene prop of the lifetime tier, one per tier in tier order, from 10 wird
   * days; tiers past 8 keep the grove in bloom. Each is lit for the sky behind it. 0 when there is
   * none yet.
   */
  fun prop(tier: Int, darkSky: Boolean): Int =
    when (tier) {
      0 -> 0
      1 -> if (darkSky) R.drawable.hafiz_widget_prop_t1_shelf_dark else R.drawable.hafiz_widget_prop_t1_shelf
      2 -> if (darkSky) R.drawable.hafiz_widget_prop_t2_sprig_cup_dark else R.drawable.hafiz_widget_prop_t2_sprig_cup
      3 -> if (darkSky) R.drawable.hafiz_widget_prop_t3_second_olive_dark else R.drawable.hafiz_widget_prop_t3_second_olive
      4 -> if (darkSky) R.drawable.hafiz_widget_prop_t4_grove_window_dark else R.drawable.hafiz_widget_prop_t4_grove_window
      5 -> if (darkSky) R.drawable.hafiz_widget_prop_t5_woven_rug_dark else R.drawable.hafiz_widget_prop_t5_woven_rug
      6 -> if (darkSky) R.drawable.hafiz_widget_prop_t6_window_star_dark else R.drawable.hafiz_widget_prop_t6_window_star
      7 -> if (darkSky) R.drawable.hafiz_widget_prop_t7_lantern_ring_dark else R.drawable.hafiz_widget_prop_t7_lantern_ring
      else -> if (darkSky) R.drawable.hafiz_widget_prop_t8_grove_in_bloom_dark else R.drawable.hafiz_widget_prop_t8_grove_in_bloom
    }

  fun day(mark: String): Int =
    when (mark) {
      "lit" -> R.drawable.hafiz_widget_flame_lit_t1
      "open" -> R.drawable.hafiz_widget_flame_unlit
      "kept" -> R.drawable.hafiz_widget_day_kept
      else -> R.drawable.hafiz_widget_day_empty
    }

  /**
   * The lamp for an entry. Lit, it shows the lifetime tier (D-35), which never falls: tier 7 adds the
   * lantern ring and tier 8 its blossoms (engagement 5.9). Unlit and glowing lamps do not change
   * with the tier. A day off shows the outline.
   */
  fun flame(entry: WidgetEntry): Int =
    when (entry.flame) {
      "lit" ->
        when (entry.tier) {
          0 -> R.drawable.hafiz_widget_flame_lit_t0
          1 -> R.drawable.hafiz_widget_flame_lit_t1
          2 -> R.drawable.hafiz_widget_flame_lit_t2
          3 -> R.drawable.hafiz_widget_flame_lit_t3
          4 -> R.drawable.hafiz_widget_flame_lit_t4
          5 -> R.drawable.hafiz_widget_flame_lit_t5
          6 -> R.drawable.hafiz_widget_flame_lit_t6
          7 -> R.drawable.hafiz_widget_flame_lit_t7
          else -> R.drawable.hafiz_widget_flame_lit_t8
        }
      "outline" -> R.drawable.hafiz_widget_flame_out
      else -> R.drawable.hafiz_widget_flame_unlit
    }
}
