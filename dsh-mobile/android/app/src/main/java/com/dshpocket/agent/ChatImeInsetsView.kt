package com.dshpocket.agent

import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import android.widget.ScrollView
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.util.ReactFindViewUtil
import kotlin.math.roundToInt
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.PixelUtil
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event

class ChatImeInsetsViewManager : SimpleViewManager<ChatImeInsetsView>() {
    override fun getName() = "RureaChatImeInsets"

    override fun createViewInstance(context: ThemedReactContext) = ChatImeInsetsView(context)

    @ReactProp(name = "readingScope")
    fun setReadingScope(view: ChatImeInsetsView, value: String?) { view.reading.scope = value }

    @ReactProp(name = "restInset")
    fun setRestInset(view: ChatImeInsetsView, value: Float) {
        view.restInset = PixelUtil.toPixelFromDIP(value).roundToInt()
    }

    override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
        mutableMapOf(ImeOverlapChangeEvent.NAME to mapOf("registrationName" to "onImeOverlapChange"))
}

class ChatImeInsetsView(private val reactContext: ThemedReactContext) : View(reactContext) {
    internal val reading = ReadingPosition()
    internal var restInset = 0
    private val windowLocation = IntArray(2)
    private var composer: View? = null
    private var reportedOverlap = 0
    private var animatedBottom: Int? = null
    private var appliedBottom = 0
    private var zeroSince = 0L
    private var openingTarget = 0
    private var lastProgress = 0
    private var animation: WindowInsetsAnimation? = null
    private var windowHeight = 0
    private var needsInsets = true
    private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
        if (isLaidOut && isShown) {
            val host = parent as? View
            if (host != null) {
                reading.update(host)
                if (Build.VERSION.SDK_INT >= 30) syncInsets(host)
            }
        }
        true
    }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        setOnApplyWindowInsetsListener { _, insets ->
            needsInsets = true
            if (Build.VERSION.SDK_INT >= 30) {
                val target = insets.getInsets(WindowInsets.Type.ime()).bottom
                if (animation == null) moveComposer(target)
                else if (target > appliedBottom) {
                    openingTarget = target
                    moveComposer(target)
                }
            }
            invalidate()
            insets
        }
        if (Build.VERSION.SDK_INT >= 30) {
            setWindowInsetsAnimationCallback(object : WindowInsetsAnimation.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onPrepare(next: WindowInsetsAnimation) {
                    if (next.typeMask and WindowInsets.Type.ime() == 0) return
                    openingTarget = 0
                    lastProgress = appliedBottom
                    animation = next
                    animatedBottom = appliedBottom
                }

                override fun onStart(next: WindowInsetsAnimation, bounds: WindowInsetsAnimation.Bounds): WindowInsetsAnimation.Bounds {
                    if (animation === next) {
                        val target = rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: 0
                        if (target > appliedBottom) openingTarget = minOf(target, bounds.upperBound.bottom)
                        moveComposer(appliedBottom.coerceIn(bounds.lowerBound.bottom, bounds.upperBound.bottom))
                    }
                    return bounds
                }

                override fun onProgress(insets: WindowInsets, running: MutableList<WindowInsetsAnimation>): WindowInsets {
                    if (animation != null && running.any { it === animation }) {
                        val bottom = insets.getInsets(WindowInsets.Type.ime()).bottom
                        if (bottom < lastProgress) openingTarget = 0
                        lastProgress = bottom
                        animatedBottom = bottom
                        moveComposer(bottom)
                    }
                    return insets
                }

                override fun onEnd(ended: WindowInsetsAnimation) {
                    if (animation !== ended) return
                    animation = null
                    animatedBottom = null
                    needsInsets = true
                    rootWindowInsets?.let { moveComposer(it.getInsets(WindowInsets.Type.ime()).bottom) }
                    invalidate()
                }
            })
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnPreDrawListener(beforeDraw)
        needsInsets = true
        requestApplyInsets()
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        needsInsets = true
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnPreDrawListener(beforeDraw)
        composer?.translationY = 0f
        composer = null
        reading.reset()
        animation = null
        animatedBottom = null
        appliedBottom = 0
        zeroSince = 0L
        super.onDetachedFromWindow()
    }

    private fun moveComposer(bottom: Int) {
        if (!isLaidOut || !isShown) return
        syncInsets(parent as? View ?: return, bottom)
    }

    private fun syncInsets(host: View, immediate: Int? = null) {
        if (Build.VERSION.SDK_INT < 30 || height <= 0) return
        if (needsInsets) {
            windowHeight = reactContext.currentActivity?.windowManager?.currentWindowMetrics?.bounds?.height() ?: return
            needsInsets = false
        }
        val input = composer?.takeIf { it.isAttachedToWindow }
            ?: ReactFindViewUtil.findView(host, "rurea-composer")?.also { composer = it } ?: return
        if (!input.isLaidOut) return
        val progress = immediate ?: animatedBottom ?: rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: return
        val imeBottom = if (animation != null) maxOf(progress, openingTarget) else progress
        if (imeBottom == 0 && appliedBottom > PixelUtil.toPixelFromDIP(80f)) {
            val now = System.nanoTime()
            if (zeroSince == 0L) zeroSince = now
            if (now - zeroSince < 96_000_000L) {
                postInvalidateOnAnimation()
                return
            }
        }
        zeroSince = 0L
        appliedBottom = imeBottom
        getLocationInWindow(windowLocation)
        val overlap = if (imeBottom > 0) (windowLocation[1] + height - windowHeight + imeBottom).coerceIn(0, height) else 0
        val gap = maxOf(restInset, overlap + PixelUtil.toPixelFromDIP(4f).roundToInt())
        input.translationY = (height - input.bottom - gap).toFloat()
        if (immediate != null || animation != null || overlap == reportedOverlap) return
        val dispatcher = UIManagerHelper.getEventDispatcherForReactTag(reactContext, id) ?: return
        dispatcher.dispatchEvent(ImeOverlapChangeEvent(UIManagerHelper.getSurfaceId(this), id, overlap))
        reportedOverlap = overlap
    }
}

internal class ReadingPosition {
    var scope: String? = null
        set(value) {
            if (field != value) reset()
            field = value
        }
    private var history: ScrollView? = null
    private var anchor: String? = null
    private var top = 0
    private var offset = 0

    fun reset() {
        history = null
        anchor = null
    }

    private fun rowKey(row: View) = (row.getTag(com.facebook.react.R.id.view_tag_native_id) as? String)
        ?.takeIf { it.startsWith("rurea-row-") }

    fun update(host: View) {
        if (scope == null) return
        val scroll = history?.takeIf { it.isAttachedToWindow }
            ?: (ReactFindViewUtil.findView(host, "rurea-history") as? ScrollView)?.also { history = it } ?: return
        val rows = scroll.getChildAt(0) as? ViewGroup ?: return
        val previous = anchor
        if (previous != null) {
            var retained: View? = null
            for (index in 0 until rows.childCount) {
                val row = rows.getChildAt(index)
                if (rowKey(row) == previous) {
                    retained = row
                    break
                }
            }
            if (retained == null) scroll.scrollTo(0, 0)
            else if (retained.top != top) scroll.scrollTo(0, (retained.top + offset).coerceAtLeast(0))
        }
        anchor = null
        for (index in 0 until rows.childCount) {
            val row = rows.getChildAt(index)
            if (row.bottom <= scroll.scrollY) continue
            if (row.top >= scroll.scrollY + scroll.height) break
            anchor = rowKey(row) ?: continue
            top = row.top
            offset = scroll.scrollY - top
            break
        }
    }
}

private class ImeOverlapChangeEvent(surfaceId: Int, viewTag: Int, private val overlap: Int) :
    Event<ImeOverlapChangeEvent>(surfaceId, viewTag) {
    override fun getEventName() = NAME

    override fun getEventData() = Arguments.createMap().apply {
        putDouble("bottom", PixelUtil.toDIPFromPixel(overlap.toFloat()).toDouble())
    }

    companion object {
        const val NAME = "topImeOverlapChange"
    }
}
