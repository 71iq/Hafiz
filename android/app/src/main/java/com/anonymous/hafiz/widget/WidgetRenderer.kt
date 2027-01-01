package com.anonymous.hafiz.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.anonymous.hafiz.MainActivity
import com.anonymous.hafiz.R
import java.util.Locale

/**
 * Builds the widget's RemoteViews (spec 3.3, 3.4 and 9.2). Both providers share the same sized
 * layouts, each used in three modes: the scene with Zayt, and the plain card in a fixed app theme or
 * in the launcher's day or night colors. From Android 12 each widget gets every size at once, so the
 * launcher switches layouts on resize without waking the app; before that the renderer picks one
 * from the size the launcher reports.
 */
object WidgetRenderer {
  /**
   * The layouts with their ideal sizes in dp. From Android 12 the launcher picks the closest ideal
   * size that fits the widget; [bucketFor] applies the same rule before that, so a size gets the same
   * layout on every version. Each minimum leaves room for a three-digit count beside the flame.
   */
  private enum class Bucket(
    val scene: Int,
    val plain: Int,
    val plainSystem: Int,
    val width: Float,
    val height: Float,
    /** The wide crop of the sky; the tile uses the square one. */
    val wideScene: Boolean,
    /** The layout has the week row. */
    val weekView: Boolean,
    /** Zayt has room here; the tiny layout keeps its width for the count or the line. */
    val art: Boolean,
    /** The line shows beside a count; where it does not, only a missing count brings it back. */
    val lineWithCount: Boolean,
    /** The smallest tile has no room for a line beside Zayt without cutting its face; without Zayt it does. */
    val lineBesideZayt: Boolean = true,
    /**
     * Engagement 4.5: a 2 by 1 shows the line beside the count only where the count alone cannot say
     * it (the entry's lineKey); without a count the line always shows.
     */
    val lineKeyOnly: Boolean = false,
    /** The layout has widget_later, the Later reminder's time (engagement 4.6). */
    val laterView: Boolean = false,
    /**
     * The scene layout has widget_prop, the lifetime tier's scene prop (engagement 5.9), and whether
     * this size has room for it beside Zayt. The wide 4 by 2 layouts put Zayt at the end beside the
     * text column, with no ground beside it for a prop clear of Zayt's hand (4.4); they have none.
     */
    val propView: Boolean = false,
    val propRoom: Boolean = propView,
    /** widget_line's text size in sp and line count, from the layout, for the drop rule. */
    val lineSp: Float = 13f,
    val lineMaxLines: Int = 2,
    /** The width widget_line can count on at the ideal size, in dp, with Zayt and without. */
    val lineDp: Float = 100f,
    val lineDpPlain: Float = 100f,
    /**
     * Engagement 4.5, 6.6: the layout has widget_month, the month ring. The tall sizes show it above
     * the week row; the 170 dp and 130 dp sizes show it in the week row's place, so the column never
     * grows past what the week row took (font scale 1.3 included).
     */
    val monthView: Boolean = false,
    val monthWithWeek: Boolean = false,
    /** The width the month label can count on beside the ring, in dp, with Zayt and without. */
    val monthDp: Float = 0f,
    val monthDpPlain: Float = 0f,
  ) {
    // Both width bands switch to the tall composition at the same height on a resizing launcher.
    // Engagement 4.5: the 4 by 2 sizes with room (TALL, WIDE_ROOMY and WIDE, which WIDE_ROOMY mirrors)
    // keep the week row and show the Later time. The month ring (GR1-06) sits above the week row on the
    // tall sizes and takes its place on the others.
    TALL_ROOMY(R.layout.hafiz_widget_wide_tall, R.layout.hafiz_widget_wide_roomy_plain, R.layout.hafiz_widget_wide_roomy_plain_system, 320f, 210f, wideScene = true, weekView = true, art = true, lineWithCount = true, laterView = true, lineSp = 15f, lineMaxLines = 3, lineDp = 108f, lineDpPlain = 108f, propView = true, monthView = true, monthWithWeek = true, monthDp = 266f, monthDpPlain = 266f),
    TALL(R.layout.hafiz_widget_wide_tall, R.layout.hafiz_widget_wide_plain, R.layout.hafiz_widget_wide_plain_system, 250f, 210f, wideScene = true, weekView = true, art = true, lineWithCount = true, laterView = true, lineSp = 15f, lineMaxLines = 3, lineDp = 108f, lineDpPlain = 108f, propView = true, monthView = true, monthWithWeek = true, monthDp = 196f, monthDpPlain = 196f),
    WIDE_ROOMY(R.layout.hafiz_widget_wide_roomy, R.layout.hafiz_widget_wide_roomy_plain, R.layout.hafiz_widget_wide_roomy_plain_system, 320f, 170f, wideScene = true, weekView = true, art = true, lineWithCount = true, laterView = true, lineSp = 15f, lineDp = 127f, lineDpPlain = 300f, monthView = true, monthDp = 101f, monthDpPlain = 274f),
    WIDE(R.layout.hafiz_widget_wide, R.layout.hafiz_widget_wide_plain, R.layout.hafiz_widget_wide_plain_system, 250f, 170f, wideScene = true, weekView = true, art = true, lineWithCount = true, laterView = true, lineSp = 15f, lineDp = 110f, lineDpPlain = 230f, monthView = true, monthDp = 84f, monthDpPlain = 204f),
    // A 4 x 2 on a launcher with short rows keeps its week row (the provider's minimum is 130 dp).
    WIDE_LOW(R.layout.hafiz_widget_wide_low, R.layout.hafiz_widget_wide_low_plain, R.layout.hafiz_widget_wide_low_plain_system, 250f, 130f, wideScene = true, weekView = true, art = true, lineWithCount = true, lineDp = 110f, lineDpPlain = 230f, monthView = true, monthDp = 84f, monthDpPlain = 204f),
    TILE(R.layout.hafiz_widget_tile, R.layout.hafiz_widget_tile_plain, R.layout.hafiz_widget_tile_plain_system, 130f, 130f, wideScene = false, weekView = false, art = true, lineWithCount = true, lineDp = 110f, lineDpPlain = 110f, propView = true),
    // Below 130 dp a line would cut Zayt's face, so the smallest tile with Zayt keeps the flame, count
    // and Zayt; the plain tile keeps its line.
    TILE_SMALL(R.layout.hafiz_widget_tile, R.layout.hafiz_widget_tile_plain, R.layout.hafiz_widget_tile_plain_system, 110f, 100f, wideScene = false, weekView = false, art = true, lineWithCount = true, lineBesideZayt = false, lineDp = 90f, lineDpPlain = 90f, propView = true, propRoom = false),
    // A wide, short widget looks like a long 2 x 1: Zayt looks up from the bottom edge.
    WIDE_SHORT(R.layout.hafiz_widget_short, R.layout.hafiz_widget_short_plain, R.layout.hafiz_widget_short_plain_system, 250f, 64f, wideScene = true, weekView = false, art = true, lineWithCount = true, lineKeyOnly = true, lineSp = 12f, lineDp = 150f, lineDpPlain = 234f),
    SHORT(R.layout.hafiz_widget_short, R.layout.hafiz_widget_short_plain, R.layout.hafiz_widget_short_plain_system, 170f, 64f, wideScene = true, weekView = false, art = true, lineWithCount = true, lineKeyOnly = true, lineSp = 12f, lineDp = 70f, lineDpPlain = 154f),
    STRIP(R.layout.hafiz_widget_strip, R.layout.hafiz_widget_strip_plain, R.layout.hafiz_widget_strip_plain_system, 210f, 40f, wideScene = true, weekView = false, art = true, lineWithCount = true, lineKeyOnly = true, lineSp = 12f, lineDp = 70f, lineDpPlain = 140f),
    // A short 2 x 1, as on five-column launchers: the flame and count with Zayt at the end and no line.
    // Without Zayt it is the strip's plain card, with the count or, with Show numbers off, the line.
    COMPACT(R.layout.hafiz_widget_compact, R.layout.hafiz_widget_strip_plain, R.layout.hafiz_widget_strip_plain_system, 130f, 48f, wideScene = true, weekView = false, art = true, lineWithCount = false, lineBesideZayt = false, lineSp = 12f, lineDp = 60f, lineDpPlain = 100f),
    TINY(R.layout.hafiz_widget_tiny, R.layout.hafiz_widget_tiny_plain, R.layout.hafiz_widget_tiny_plain_system, 100f, 40f, wideScene = true, weekView = false, art = false, lineWithCount = false, lineSp = 12f, lineDp = 66f, lineDpPlain = 66f),
  }

  /** Rendering mode for previews, a live entry, or a celebration earned in this session. */
  enum class Motion { NONE, IDLE, CELEBRATE }

  private val WEEK_LABELS = intArrayOf(
    R.id.widget_week_label_0, R.id.widget_week_label_1, R.id.widget_week_label_2, R.id.widget_week_label_3,
    R.id.widget_week_label_4, R.id.widget_week_label_5, R.id.widget_week_label_6,
  )
  private val WEEK_MARKS = intArrayOf(
    R.id.widget_week_mark_0, R.id.widget_week_mark_1, R.id.widget_week_mark_2, R.id.widget_week_mark_3,
    R.id.widget_week_mark_4, R.id.widget_week_mark_5, R.id.widget_week_mark_6,
  )

  private const val REQUEST_TAP_WIRD = 2001
  private const val REQUEST_TAP_HOME = 2002
  private const val REQUEST_TAP_KAHF = 2003
  private const val REQUEST_LATER = 2004

  /** Renders every placed widget. Each id is separate, so one failure leaves the others correct. */
  fun renderAll(
    context: Context,
    manager: AppWidgetManager,
    ids: IntArray,
    timeline: WidgetTimeline?,
    selection: WidgetSelection,
    appearance: WidgetAppearance?,
    motion: Motion = Motion.NONE,
    later: LaterStore.WidgetLater = LaterStore.WidgetLater(null, false, null),
  ) {
    for (id in ids) {
      try {
        manager.updateAppWidget(id, viewsFor(context, manager.getAppWidgetOptions(id), timeline, selection, appearance, motion, later))
      } catch (error: Exception) {
        // The neutral view failed too: the widget keeps its previous view.
        WidgetLog.failure("render", error)
      }
    }
  }

  /**
   * The add-widget dialog's preview: today's state, still. From Android 12 the launcher picks the
   * layout for the preview's size, as it will for the placed widget; before that, the typical one.
   */
  fun buildPreview(context: Context, kind: String): RemoteViews {
    val timeline = WidgetStore.readTimeline(context)
    val selection = timeline?.let { WidgetSelector.select(it, System.currentTimeMillis(), java.util.TimeZone.getDefault()) }
    if (timeline != null && selection is WidgetSelection.Entry) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          return RemoteViews(Bucket.entries.associate { SizeF(it.width, it.height) to entryViews(context, it, timeline, selection.entry, Motion.NONE) })
        }
        val bucket = if (kind == "medium") Bucket.WIDE_ROOMY else Bucket.TILE
        return entryViews(context, bucket, timeline, selection.entry, Motion.NONE, SizeF(bucket.width, bucket.height))
      } catch (error: Exception) {
        WidgetLog.failure("preview", error)
      }
    }
    return neutralViews(context, WidgetStore.readAppearance(context))
  }

  private fun viewsFor(
    context: Context,
    options: Bundle,
    timeline: WidgetTimeline?,
    selection: WidgetSelection,
    appearance: WidgetAppearance?,
    motion: Motion,
    later: LaterStore.WidgetLater,
  ): RemoteViews {
    if (timeline != null && selection is WidgetSelection.Entry) {
      try {
        // A lock-screen host may offer a large slot. Keep it to the streak tile:
        // no week history, monthly progress or action to reschedule a reminder.
        val keyguard = (options.getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY) and
          AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD) != 0
        // The standard TalkBack description includes history and private reminder
        // details. Use only the tile summary for hosts that report a locked surface.
        val entry = if (keyguard) {
          val strings = localizedContext(context, timeline.language)
          val item = selection.entry
          fun label(action: Int) = listOfNotNull(item.count, item.line, strings.getString(action)).joinToString(". ")
          item.copy(
            contentDescription = label(R.string.hafiz_widget_unlock),
            lineDescription = item.lineTap?.let { label(R.string.hafiz_widget_unlock_kahf) },
          )
        } else selection.entry
        val buckets = if (keyguard) Bucket.entries.filterNot { it.weekView || it.laterView || it.monthView } else Bucket.entries
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          return RemoteViews(buckets.associate { SizeF(it.width, it.height) to entryViews(context, it, timeline, entry, motion, later = later) })
        }
        val size = reportedSize(context, options)
        return entryViews(context, bucketFor(size, buckets), timeline, entry, motion, size, later)
      } catch (error: Exception) {
        WidgetLog.failure("entry", error)
      }
    }
    return neutralViews(context, appearance)
  }

  /**
   * Before Android 12, from the size the launcher reports: the bucket whose ideal size fits and lies
   * closest, as RemoteViews chooses among sized layouts from Android 12; with none fitting, tiny.
   */
  private fun bucketFor(size: SizeF, buckets: List<Bucket>): Bucket {
    val width = size.width
    val height = size.height
    return buckets
      .filter { it.width <= width && it.height <= height }
      .minByOrNull { (width - it.width) * (width - it.width) + (height - it.height) * (height - it.height) }
      ?: Bucket.TINY
  }

  /** The widget's size in dp as the launcher reports it before Android 12, for the current orientation. */
  private fun reportedSize(context: Context, options: Bundle): SizeF {
    val landscape = context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val width = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
    val height = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
    return SizeF(width.toFloat(), height.toFloat())
  }

  /**
   * Before Android 12 launchers do not round a widget's corners, and a full-bleed sky would show square
   * ones. The sky is then drawn at the widget's reported size with the card's radius, at 2 px per dp:
   * the soft gradients need no more, and the update stays small. Null keeps the plain resource.
   */
  private fun roundedScene(context: Context, resource: Int, size: SizeF?): Bitmap? {
    if (size == null || size.width < 1f || size.height < 1f) return null
    val scale = 2f
    val width = (size.width * scale).toInt()
    val height = (size.height * scale).toInt()
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeResource(context.resources, resource, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val sample = maxOf(1, minOf(bounds.outWidth / width, bounds.outHeight / height))
    val source = BitmapFactory.decodeResource(context.resources, resource, BitmapFactory.Options().apply { inSampleSize = sample })
      ?: return null
    // Centre-crop the sky to the widget's shape, as the layout's centerCrop would.
    val target = width.toFloat() / height
    val crop = if (source.width.toFloat() / source.height > target) {
      val cropWidth = (source.height * target).toInt()
      Rect((source.width - cropWidth) / 2, 0, (source.width + cropWidth) / 2, source.height)
    } else {
      val cropHeight = (source.width / target).toInt()
      Rect(0, (source.height - cropHeight) / 2, source.width, (source.height + cropHeight) / 2)
    }
    val cropped = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    Canvas(cropped).drawBitmap(source, crop, Rect(0, 0, width, height), Paint(Paint.FILTER_BITMAP_FLAG))
    source.recycle()
    val radius = context.resources.getDimension(R.dimen.hafiz_widget_radius) / context.resources.displayMetrics.density * scale
    val rounded = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(cropped, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
    Canvas(rounded).drawRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), radius, radius, paint)
    cropped.recycle()
    return rounded
  }

  private fun entryViews(
    context: Context,
    bucket: Bucket,
    timeline: WidgetTimeline,
    entry: WidgetEntry,
    motion: Motion,
    size: SizeF? = null,
    later: LaterStore.WidgetLater = LaterStore.WidgetLater(null, false, null),
  ): RemoteViews {
    val pose = entry.pose
    val colors = timeline.colors
    val layout = when {
      pose != null -> bucket.scene
      colors != null -> bucket.plain
      else -> bucket.plainSystem
    }
    val views = RemoteViews(context.packageName, layout)
    views.setInt(android.R.id.background, "setLayoutDirection", if (timeline.rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR)

    // A lit flame keeps its own colors; zero and calm waiting flames are one color, tinted like the
    // text. A color filter of 0 leaves the drawable as it is, clearing a tint from a reapplied view.
    // PHONE-2 G3: with Zayt, the scene follows the phone. Each color and image is a pair, the scene's
    // own for a light phone and its night variant's for a dark one; the plain cards use one value.
    val sky = if (pose != null) Sky(entry.scene) else null
    val night = Sky.systemNight()
    var flameTint = Tone.of(0)
    // The one-color lamps' tints, the outline of a day off and the unlit lamp; 0 keeps the System theme's own.
    var outTint = Tone.of(0)
    var waitTint = Tone.of(0)
    var outline = Tone.of(WidgetArt.Outline.SYSTEM)
    // Week row colors: label, open-day flame, kept and empty dots. 0 keeps the System theme's own.
    var weekColors = listOf(Tone.of(0), Tone.of(0), Tone.of(0))
    if (sky != null) {
      val rounded = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) roundedScene(context, sky.image(night, bucket.wideScene), size) else null
      if (rounded != null) {
        views.setImageViewBitmap(R.id.widget_scene, rounded)
      } else {
        setImage(context, views, R.id.widget_scene, sky.tone { WidgetArt.scene(it, bucket.wideScene) }, night)
      }
      setColor(views, R.id.widget_count, "setTextColor", sky.ink { if (entry.flame == "lit") it.lit else it.primary }, night)
      setColor(views, R.id.widget_line, "setTextColor", sky.ink { it.primary }, night)
      if (bucket.laterView) setColor(views, R.id.widget_later, "setTextColor", sky.ink { it.secondary }, night)
      outTint = sky.ink { it.secondary }
      waitTint = sky.ink { it.primary }
      outline = sky.ink { if (it.light) WidgetArt.Outline.LIGHT else WidgetArt.Outline.DARK }
      weekColors = listOf(sky.ink { it.secondary }, sky.ink { it.primary }, sky.ink { it.secondary })
    } else if (colors != null) {
      views.setInt(R.id.widget_scene, "setColorFilter", colors.surface)
      views.setTextColor(R.id.widget_count, colors.accentText)
      views.setTextColor(R.id.widget_line, colors.textPrimary)
      if (bucket.laterView) views.setTextColor(R.id.widget_later, colors.textSecondary)
      outTint = Tone.of(colors.textSecondary)
      waitTint = Tone.of(colors.accent)
      outline = Tone.of(if (Color.luminance(colors.textPrimary) > 0.5f) WidgetArt.Outline.LIGHT else WidgetArt.Outline.DARK)
      weekColors = listOf(Tone.of(colors.textSecondary), Tone.of(colors.accent), Tone.of(colors.textSecondary))
    }
    var flame = Tone.of(WidgetArt.flame(entry))
    when (entry.flame) {
      "outline" -> flameTint = outTint
      "unlit" -> flameTint = waitTint
      // A stake evening's lamp glows, still: no pulse counts the evening down (D-60).
      "glow" -> flame = outline.map { WidgetArt.glow(it) }
    }
    setImage(context, views, R.id.widget_flame, flame, night)
    // The System theme's unlit drawables carry the launcher's day or night color themselves.
    if (pose != null || colors != null) setColor(views, R.id.widget_flame, "setColorFilter", flameTint, night)

    showText(views, R.id.widget_count, entry.count)
    val zayt = if (bucket.art) pose else null
    val lineWanted = (bucket.lineWithCount || entry.count == null) &&
      (bucket.lineBesideZayt || zayt == null) &&
      (!bucket.lineKeyOnly || entry.lineKey || entry.count == null)
    // Engagement 4.5: a line that would not fit at the system font scale is dropped, never cut,
    // unless it is all the widget has to say.
    val line = entry.line?.takeIf { lineWanted && (entry.count == null || lineFits(context, bucket, it, zayt != null)) }
    showText(views, R.id.widget_line, line)
    // The plan or grace note is spoken in the label only; the widget stays minimal (owner, 2026-11-21).
    // The Later time is the one note shown, on the sizes with room for it. Engagement 2.8.1, 4.6: where
    // none waits, the entry may offer the Later chip, which the receiver replaces with "Later: {{time}}".
    if (bucket.laterView) {
      val laterText = later.label ?: entry.later
      val chip = laterText == null && later.chip && entry.laterChip != null
      showText(views, R.id.widget_later, laterText ?: entry.laterChip?.takeIf { chip })
      if (chip) {
        val padH = dp(context, 12f)
        val padV = dp(context, 6f)
        views.setInt(R.id.widget_later, "setBackgroundResource", R.drawable.hafiz_widget_chip)
        views.setViewPadding(R.id.widget_later, padH, padV, padH, padV)
        views.setOnClickPendingIntent(R.id.widget_later, laterIntent(context))
      }
    }
    // Engagement 4.5: the month ring, or the week row, or both on the tall sizes; never both elsewhere.
    val month = entry.month?.takeIf { bucket.monthView }
    if (bucket.monthView) showMonth(context, views, bucket, month, sky, colors, zayt != null, night)
    if (bucket.weekView) {
      if (month != null && !bucket.monthWithWeek) views.setViewVisibility(R.id.widget_week, View.GONE)
      else showWeek(views, entry.week, weekColors, night)
    }

    views.setViewVisibility(R.id.widget_art, if (zayt == null) View.GONE else View.VISIBLE)
    if (zayt != null) WidgetZayt.forEntry(entry).bind(views, motion)
    // The prop belongs to Zayt's scene: none on the plain card or where Zayt is hidden. The plain
    // layouts are inflated apart from the scene ones, where the prop starts hidden.
    if (bucket.propView && pose != null) {
      // A tier from 1 has a prop on every sky; it is lit for the sky behind it.
      val prop = if (zayt != null && bucket.propRoom && sky != null) sky.ink { WidgetArt.prop(entry.tier, it.light) } else Tone.of(0)
      if (prop.day != 0) setImage(context, views, R.id.widget_prop, prop, night)
      views.setViewVisibility(R.id.widget_prop, if (prop.day != 0) View.VISIBLE else View.GONE)
    }

    // Engagement 4.6: the al-Kahf tap and its label go with the line, so a size that hides the line
    // (COMPACT and TINY beside a count, the small tile beside Zayt, or one that does not fit) keeps
    // the entry's own tap and label.
    val lineTap = entry.lineTap?.takeIf { line != null }
    views.setContentDescription(android.R.id.background, if (lineTap != null) entry.lineDescription else entry.contentDescription)
    views.setOnClickPendingIntent(android.R.id.background, tapIntent(context, lineTap ?: entry.tap))
    return views
  }

  /** The 4 by 2 widget's last seven days, oldest at the start; Arabic runs them right to left. */
  private fun showWeek(views: RemoteViews, week: List<WidgetDay>, colors: List<Tone<Int>>, night: Boolean) {
    views.setViewVisibility(R.id.widget_week, if (week.size == WEEK_LABELS.size) View.VISIBLE else View.GONE)
    if (week.size != WEEK_LABELS.size) return
    val (label, open, dot) = colors
    for ((index, day) in week.withIndex()) {
      views.setTextViewText(WEEK_LABELS[index], day.label)
      if (label.day != 0) setColor(views, WEEK_LABELS[index], "setTextColor", label, night)
      views.setImageViewResource(WEEK_MARKS[index], WidgetArt.day(day.mark))
      val tint = when (day.mark) {
        "lit" -> Tone.of(0)
        "open" -> open
        else -> dot
      }
      // Only the System theme leaves the drawables' own day or night colors.
      if (label.day != 0) setColor(views, WEEK_MARKS[index], "setColorFilter", tint, night)
    }
  }

  /**
   * Engagement 4.5, 6.6 (GR1-06): the month ring and its label. The ring is drawn here at the share
   * filled, in the sky's or the theme's ink, and the month-ring mark stands for a met month. The label
   * is w.note.month where it fits on one line at the system font scale, else the count alone, else
   * none; the spoken label always carries w.note.month.
   */
  private fun showMonth(
    context: Context,
    views: RemoteViews,
    bucket: Bucket,
    month: WidgetMonth?,
    sky: Sky?,
    colors: WidgetColors?,
    withZayt: Boolean,
    night: Boolean,
  ) {
    views.setViewVisibility(R.id.widget_month, if (month == null) View.GONE else View.VISIBLE)
    if (month == null) return
    val width = if (withZayt) bucket.monthDp else bucket.monthDpPlain
    val label = listOf(month.label, month.short).firstOrNull { textFits(context, it, MONTH_LABEL_SP, width) }
    showText(views, R.id.widget_month_label, label)
    // Ink: the sky's secondary and lit colors, the fixed theme's, or the launcher's day and night ones.
    val ink: Tone<Int>
    val fill: Tone<Int>
    val darkMark: Tone<Boolean>
    when {
      sky != null -> {
        ink = sky.ink { it.secondary }
        fill = sky.ink { if (it.light) it.lit else it.primary }
        darkMark = sky.ink { it.light }
      }
      colors != null -> {
        ink = Tone.of(colors.textSecondary)
        fill = Tone.of(colors.accent)
        darkMark = Tone.of(Color.luminance(colors.surface) < 0.5f)
      }
      else -> {
        ink = Tone(systemColor(context, R.color.hafiz_widget_text_secondary, false), systemColor(context, R.color.hafiz_widget_text_secondary, true))
        fill = Tone(systemColor(context, R.color.hafiz_widget_accent, false), systemColor(context, R.color.hafiz_widget_accent, true))
        darkMark = Tone(false, true)
      }
    }
    if (label != null && (sky != null || colors != null)) setColor(views, R.id.widget_month_label, "setTextColor", ink, night)
    if (month.percent >= 100) {
      setImage(context, views, R.id.widget_month_ring, darkMark.map { if (it) R.drawable.hafiz_widget_month_ring_dark else R.drawable.hafiz_widget_month_ring }, night)
      return
    }
    val day = ringBitmap(context, month.percent, fill.day, ink.day)
    val nightRing = if (fill.night == fill.day && ink.night == ink.day) day else ringBitmap(context, month.percent, fill.night, ink.night)
    if (nightRing === day || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      views.setImageViewBitmap(R.id.widget_month_ring, if (night) nightRing else day)
    } else {
      views.setIcon(R.id.widget_month_ring, "setImageIcon", Icon.createWithBitmap(day), Icon.createWithBitmap(nightRing))
    }
  }

  /** The ring at `percent`, 20 dp at 2 px per dp: a faint full track and the filled arc from the top. */
  private fun ringBitmap(context: Context, percent: Int, fill: Int, track: Int): Bitmap {
    val size = (MONTH_RING_DP * 2).toInt()
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val stroke = size * 0.16f
    val bounds = RectF(stroke / 2, stroke / 2, size - stroke / 2, size - stroke / 2)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND }
    paint.color = Color.argb(70, Color.red(track), Color.green(track), Color.blue(track))
    canvas.drawOval(bounds, paint)
    if (percent > 0) {
      paint.color = fill
      // RTL keeps the clockwise fill: a ring has no reading direction.
      canvas.drawArc(bounds, -90f, 360f * percent / 100f, false, paint)
    }
    return bitmap
  }

  private fun systemColor(context: Context, id: Int, night: Boolean): Int {
    val configuration = Configuration(context.resources.configuration)
    configuration.uiMode = (configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
      (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
    return context.createConfigurationContext(configuration).getColor(id)
  }

  /** Whether `text` fits on one line of `sp` text at the system font scale within `width` dp. */
  private fun textFits(context: Context, text: String, sp: Float, width: Float): Boolean {
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      textSize = sp * context.resources.configuration.fontScale
    }
    return paint.measureText(text) <= width
  }

  private const val MONTH_LABEL_SP = 12f
  private const val MONTH_RING_DP = 20f

  /** A value for a light phone and one for a phone in night mode. */
  private data class Tone<T>(val day: T, val night: T) {
    fun <R> map(transform: (T) -> R): Tone<R> = Tone(transform(day), transform(night))
    fun pick(night: Boolean): T = if (night) this.night else day

    companion object {
      fun <T> of(value: T): Tone<T> = Tone(value, value)
    }
  }

  /**
   * PHONE-2 G3: a scene and the variant a phone in night mode shows instead, so values-night is never
   * covered by a day sky. The timeline keeps its evening rule for a light phone.
   */
  private class Sky(scene: String) {
    private val scenes = Tone(scene, WidgetArt.nightScene(scene))

    fun <R> tone(pick: (String) -> R): Tone<R> = scenes.map(pick)
    fun <R> ink(pick: (WidgetArt.Ink) -> R): Tone<R> = scenes.map { pick(WidgetArt.ink(it)) }
    fun image(night: Boolean, wide: Boolean): Int = WidgetArt.scene(scenes.pick(night), wide)

    companion object {
      /**
       * Whether the phone is in night mode now, from the system's own configuration rather than the
       * app's theme. Before Android 12 the renderer picks with it; from 12 the launcher picks at each
       * inflation, so a widget changes with the phone without waking Hafiz.
       */
      fun systemNight(): Boolean =
        (Resources.getSystem().configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }
  }

  /** Calls an int setter with the color for the phone's mode, chosen by the launcher from Android 12. */
  private fun setColor(views: RemoteViews, id: Int, method: String, tone: Tone<Int>, night: Boolean) {
    if (tone.day == tone.night || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      views.setInt(id, method, tone.pick(night))
    } else {
      views.setColorInt(id, method, tone.day, tone.night)
    }
  }

  /** Shows the drawable for the phone's mode, chosen by the launcher from Android 12. */
  private fun setImage(context: Context, views: RemoteViews, id: Int, tone: Tone<Int>, night: Boolean) {
    if (tone.day == tone.night || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      views.setImageViewResource(id, tone.pick(night))
    } else {
      views.setIcon(id, "setImageIcon", Icon.createWithResource(context, tone.day), Icon.createWithResource(context, tone.night))
    }
  }

  /**
   * "Open Hafiz to see today's wird", with no numbers, in the language and colors of the last
   * accepted timeline, or the system's before any.
   */
  internal fun neutralViews(context: Context, appearance: WidgetAppearance?): RemoteViews {
    val localized = appearance?.let { localizedContext(context, it.language) } ?: context
    val layout = if (appearance?.colors == null) R.layout.hafiz_widget_message_system else R.layout.hafiz_widget_message
    val views = RemoteViews(context.packageName, layout)
    if (appearance != null) {
      views.setInt(
        android.R.id.background,
        "setLayoutDirection",
        if (appearance.language == "ar") View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR,
      )
    }
    appearance?.colors?.let { colors ->
      views.setInt(R.id.widget_bg, "setColorFilter", colors.surface)
      views.setTextColor(R.id.widget_headline, colors.textPrimary)
    }
    views.setTextViewText(R.id.widget_headline, localized.getString(R.string.hafiz_widget_open_app))
    views.setContentDescription(android.R.id.background, localized.getString(R.string.hafiz_widget_open_app_description))
    views.setOnClickPendingIntent(android.R.id.background, tapIntent(context, "home"))
    return views
  }

  internal fun localizedContext(context: Context, language: String): Context {
    val configuration = Configuration(context.resources.configuration)
    configuration.setLocale(Locale.forLanguageTag(language))
    return context.createConfigurationContext(configuration)
  }

  /**
   * Engagement 4.5: whether `text` wraps into the bucket's lines at the system font scale, measured
   * with the line's typeface against the width the bucket can count on at its ideal size. Sizes are
   * in dp throughout: a text size of sp times the font scale measures in dp. Words wrap whole, as
   * the TextView's breakStrategy does; a word wider than a line never fits.
   */
  private fun lineFits(context: Context, bucket: Bucket, text: String, withZayt: Boolean): Boolean {
    val width = if (withZayt) bucket.lineDp else bucket.lineDpPlain
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      textSize = bucket.lineSp * context.resources.configuration.fontScale
    }
    val space = paint.measureText(" ")
    var lines = 1
    var used = 0f
    for (word in text.split(' ')) {
      val wordWidth = paint.measureText(word)
      if (wordWidth > width) return false
      val next = if (used == 0f) wordWidth else used + space + wordWidth
      if (next <= width) {
        used = next
      } else {
        lines += 1
        used = wordWidth
        if (lines > bucket.lineMaxLines) return false
      }
    }
    return true
  }

  private fun dp(context: Context, value: Float): Int = (value * context.resources.displayMetrics.density).toInt()

  /** The Later chip's tap: HafizLaterReceiver moves today's reminder without opening Hafiz. */
  private fun laterIntent(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      REQUEST_LATER,
      Intent(context, HafizLaterReceiver::class.java).setAction(HafizLaterReceiver.ACTION_WIDGET),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  private fun showText(views: RemoteViews, id: Int, text: String?) {
    if (text == null) {
      views.setViewVisibility(id, View.GONE)
    } else {
      views.setTextViewText(id, text)
      views.setViewVisibility(id, View.VISIBLE)
    }
  }

  /**
   * Opens MainActivity with hafiz://widget?to=wird, ?to=home or ?to=kahf (the Friday al-Kahf line),
   * which +native-intent routes.
   */
  internal fun tapIntent(context: Context, tap: String): PendingIntent {
    val target = when (tap) {
      "wird", "kahf" -> tap
      else -> "home"
    }
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("hafiz://widget?to=$target"))
      .setClass(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(
      context,
      when (target) {
        "wird" -> REQUEST_TAP_WIRD
        "kahf" -> REQUEST_TAP_KAHF
        else -> REQUEST_TAP_HOME
      },
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
