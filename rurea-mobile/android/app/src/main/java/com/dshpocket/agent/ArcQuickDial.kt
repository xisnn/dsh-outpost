package com.dshpocket.agent

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import com.dshpocket.agent.core.ArcAction
import com.dshpocket.agent.core.ArcSectors
import com.dshpocket.agent.core.CapsuleEdge
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** The pull handle retains its pointer while this sibling window draws the four sectors. */
internal class ArcQuickDial(
    service: OutpostAccessibilityService,
    private val ui: AccessibilityOverlayUi,
    private val dock: CapsuleEdge,
    private val originScreenX: Float,
    private val originScreenY: Float,
    private val slots: List<ArcAction>,
    private val finish: (ArcAction?) -> Unit,
) : FrameLayout(service) {
    private val location = IntArray(2)
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val ring = RectF()
    private val sign = if (dock == CapsuleEdge.LEFT) 1 else -1
    private var cx = 0f
    private var cy = 0f
    private var selected: Int? = null

    init {
        setWillNotDraw(false)
        contentDescription = "弧形快捷盘"
        for (action in slots) {
            val label = ui.label(action.compactTitle, 13f).apply {
                gravity = Gravity.CENTER
                contentDescription = action.title
                isFocusable = true
                setOnClickListener { finish(action) }
            }
            addView(label, LayoutParams(ui.dp(62), ui.dp(44)))
        }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        getLocationOnScreen(location)
        cx = originScreenX - location[0]
        val radius = ui.dp(ArcSectors.OUTER_DP).coerceAtMost(height / 2)
        cy = (originScreenY - location[1]).coerceIn(radius.toFloat(), (height - radius).toFloat())
        for (i in slots.indices) {
            val a = Math.toRadians(-90.0 + ArcSectors.SECTOR_DEGREES * (i + .5))
            val label = getChildAt(i)
            val x = (cx + sign * cos(a) * ui.dp(ArcSectors.LABEL_RADIUS_DP) - label.measuredWidth / 2).roundToInt()
            val y = (cy + sin(a) * ui.dp(ArcSectors.LABEL_RADIUS_DP) - label.measuredHeight / 2).roundToInt()
            label.layout(x, y, x + label.measuredWidth, y + label.measuredHeight)
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val outer = ui.dp(ArcSectors.OUTER_DP)
        val inner = ui.dp(ArcSectors.INNER_DP)
        val mid = (outer + inner) / 2f
        ring.set(cx - mid, cy - mid, cx + mid, cy + mid)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = (outer - inner).toFloat()
        canvas.save()
        canvas.scale(sign.toFloat(), 1f, cx, cy)
        for (i in slots.indices) {
            paint.color = if (i == selected) ui.accent else ui.paper
            canvas.drawArc(ring, -89.5f + i * ArcSectors.SECTOR_DEGREES, ArcSectors.SECTOR_DEGREES - 1f, false, paint)
        }
        paint.color = ui.line
        paint.strokeWidth = ui.dp(1).toFloat()
        canvas.drawCircle(cx, cy, outer.toFloat(), paint)
        canvas.drawCircle(cx, cy, inner.toFloat(), paint)
        canvas.restore()
    }

    private fun indexAt(x: Float, y: Float): Int? = ArcSectors.index((x - cx) / density, (y - cy) / density, dock)

    fun track(rawX: Float, rawY: Float): ArcAction? {
        if (!isLaidOut) return null
        getLocationOnScreen(location)
        val index = indexAt(rawX - location[0], rawY - location[1])
        if (index != selected) {
            selected = index
            for (i in slots.indices) (getChildAt(i) as android.widget.TextView).setTextColor(if (i == index) ui.onAccent else ui.ink)
            invalidate()
        }
        return index?.let(slots::get)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent) = true
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> track(event.rawX, event.rawY)
            MotionEvent.ACTION_UP -> finish(track(event.rawX, event.rawY))
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_OUTSIDE -> finish(null)
        }
        return true
    }
}
