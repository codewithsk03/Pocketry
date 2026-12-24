package app.pocketry.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class TodaySpendWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (appWidgetId in appWidgetIds) {
            updateSingleWidget(context, appWidgetManager, appWidgetId)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action ?: return
        if (
            action == Intent.ACTION_DATE_CHANGED ||
            action == Intent.ACTION_TIME_CHANGED ||
            action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            updateAllWidgets(context)
        }
    }

    companion object {
        const val PREFS_NAME = "pocketry_widget_prefs"
        private const val KEY_AMOUNT = "today_amount"
        private const val KEY_CURRENCY = "currency"
        private const val KEY_HIDDEN = "hide_amounts"
        private const val KEY_DATE = "date_iso"

        fun todayIso(): String {
            return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        }

        fun saveTodaySpend(context: Context, amount: Double, currency: String, hidden: Boolean) {
            val safeAmount = if (amount.isFinite() && amount >= 0.0) amount else 0.0
            val safeCurrency = currency.trim().take(4).ifEmpty { "\u20B9" }
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putFloat(KEY_AMOUNT, safeAmount.toFloat())
                .putString(KEY_CURRENCY, safeCurrency)
                .putBoolean(KEY_HIDDEN, hidden)
                .putString(KEY_DATE, todayIso())
                .apply()
            updateAllWidgets(context)
        }

        fun clearSpend(context: Context) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .remove(KEY_AMOUNT)
                .remove(KEY_HIDDEN)
                .putString(KEY_DATE, todayIso())
                .apply()
            updateAllWidgets(context)
        }

        fun updateAllWidgets(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(
                ComponentName(context, TodaySpendWidgetProvider::class.java)
            )
            for (id in ids) {
                updateSingleWidget(context, manager, id)
            }
        }

        private fun formatIndianMoney(amount: Double, currency: String): String {
            val nf = NumberFormat.getNumberInstance(Locale("en", "IN"))
            nf.minimumFractionDigits = 0
            nf.maximumFractionDigits = 2
            return "$currency${nf.format(amount)}"
        }

        private fun updateSingleWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int
        ) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val savedDate = prefs.getString(KEY_DATE, "") ?: ""
            val currentDate = todayIso()
            val amount = if (savedDate == currentDate) {
                prefs.getFloat(KEY_AMOUNT, 0f).toDouble().coerceAtLeast(0.0)
            } else {
                0.0
            }
            val currency = prefs.getString(KEY_CURRENCY, "\u20B9") ?: "\u20B9"
            val hidden = prefs.getBoolean(KEY_HIDDEN, false)

            val bgRes = when {
                amount < 200.0 -> R.drawable.bg_widget_green
                amount <= 300.0 -> R.drawable.bg_widget_yellow
                else -> R.drawable.bg_widget_red
            }

            val displayText = if (hidden) "\u2022\u2022\u2022\u2022" else formatIndianMoney(amount, currency)

            val views = RemoteViews(context.packageName, R.layout.widget_today_spend)
            views.setInt(R.id.widget_root, "setBackgroundResource", bgRes)
            views.setTextViewText(R.id.widget_amount, displayText)

            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_root, pendingIntent)

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }
    }
}
