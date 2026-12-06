package com.anonymous.hafiz.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.anonymous.hafiz.R

/**
 * Engagement 4.10: the "Today's page" widget, a calm card in the app theme with no Zayt, count or
 * urgency. The 2 by 2 shows the entry's title; the 4 by 2 adds its detail. From Android 12 the
 * launcher picks the size's layout on resize without waking the app; before that the renderer picks
 * it from the size the launcher reports. Without a stored page timeline (no plan yet, or one that
 * did not pass) it shows the Zayt widget's neutral "Open Hafiz to see today".
 */
object PageWidgetRenderer {
  /** A fixed app theme or the launcher's day and night colors; distinct IDs force reinflation. */
  private enum class Size(val fixed: Int, val system: Int, val width: Float, val height: Float, val detail: Boolean) {
    SQUARE(R.layout.hafiz_widget_page, R.layout.hafiz_widget_page_system, 110f, 110f, detail = false),
    WIDE(R.layout.hafiz_widget_page_wide, R.layout.hafiz_widget_page_wide_system, 250f, 110f, detail = true),
  }

  fun renderAll(
    context: Context,
    manager: AppWidgetManager,
    ids: IntArray,
    timeline: PageWidgetTimeline?,
    selection: PageWidgetSelector.Selection?,
    appearance: WidgetAppearance?,
  ) {
    for (id in ids) {
      try {
        manager.updateAppWidget(id, viewsFor(context, manager.getAppWidgetOptions(id), timeline, selection, appearance))
      } catch (error: Exception) {
        WidgetLog.failure("renderPage", error)
      }
    }
  }

  private fun viewsFor(
    context: Context,
    options: Bundle,
    timeline: PageWidgetTimeline?,
    selection: PageWidgetSelector.Selection?,
    appearance: WidgetAppearance?,
  ): RemoteViews {
    if (timeline != null && selection != null) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          return RemoteViews(Size.entries.associate { SizeF(it.width, it.height) to entryViews(context, it, timeline, selection.entry) })
        }
        return entryViews(context, sizeFor(context, options), timeline, selection.entry)
      } catch (error: Exception) {
        WidgetLog.failure("pageEntry", error)
      }
    }
    return WidgetRenderer.neutralViews(context, appearance)
  }

  /** Before Android 12: the 4 by 2 layout once the reported width fits it, otherwise the 2 by 2. */
  private fun sizeFor(context: Context, options: Bundle): Size {
    val landscape = context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val width = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
    return if (width >= Size.WIDE.width) Size.WIDE else Size.SQUARE
  }

  private fun entryViews(context: Context, size: Size, timeline: PageWidgetTimeline, entry: PageWidgetEntry): RemoteViews {
    val colors = timeline.colors
    val views = RemoteViews(context.packageName, if (colors != null) size.fixed else size.system)
    views.setInt(android.R.id.background, "setLayoutDirection", if (timeline.rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR)
    // The System theme keeps the layout's resource colors, which follow the launcher's night mode.
    if (colors != null) {
      views.setInt(R.id.widget_bg, "setColorFilter", colors.surface)
      views.setTextColor(R.id.widget_page_label, colors.accentText)
      views.setTextColor(R.id.widget_page_title, colors.textPrimary)
      views.setTextColor(R.id.widget_page_detail, colors.textSecondary)
    }
    val localized = WidgetRenderer.localizedContext(context, timeline.language)
    views.setTextViewText(R.id.widget_page_label, localized.getString(R.string.hafiz_widget_page_label))
    views.setTextViewText(R.id.widget_page_title, entry.title)
    val detail = entry.detail?.takeIf { size.detail }
    if (detail == null) {
      views.setViewVisibility(R.id.widget_page_detail, View.GONE)
    } else {
      views.setTextViewText(R.id.widget_page_detail, detail)
      views.setViewVisibility(R.id.widget_page_detail, View.VISIBLE)
    }
    // The label speaks the detail on every size, as the Zayt widget speaks its note (owner, 2026-11-21).
    views.setContentDescription(android.R.id.background, entry.contentDescription)
    views.setOnClickPendingIntent(android.R.id.background, WidgetRenderer.tapIntent(context, entry.tap))
    return views
  }
}
