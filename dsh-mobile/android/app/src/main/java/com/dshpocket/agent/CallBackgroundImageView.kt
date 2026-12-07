package com.dshpocket.agent

import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.widget.ImageView
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Lightweight native image view for custom voice-call backgrounds.
 *
 * Uses Android API 28+ ImageDecoder + AnimatedImageDrawable so both GIF and
 * Animated WebP play smoothly offline without extra Fresco artifacts, while
 * strictly freezing on frame 0 when Reduce Motion / pause sets playing=false.
 */
class RureaCallBackgroundViewManager : SimpleViewManager<CallBackgroundImageView>() {
    override fun getName(): String = "RureaCallBackgroundView"

    override fun createViewInstance(context: ThemedReactContext): CallBackgroundImageView =
        CallBackgroundImageView(context)

    @ReactProp(name = "uri")
    fun setUri(view: CallBackgroundImageView, uri: String?) = view.setSourceUri(uri)

    @ReactProp(name = "playing", defaultBoolean = true)
    fun setPlaying(view: CallBackgroundImageView, playing: Boolean) = view.setPlaying(playing)

    override fun onDropViewInstance(view: CallBackgroundImageView) {
        view.release()
        super.onDropViewInstance(view)
    }
}

class CallBackgroundImageView(context: ThemedReactContext) : ImageView(context) {
    private val appContext = context.applicationContext
    private val generation = AtomicInteger(0)
    private var currentUri: String? = null
    private var playing: Boolean = true
    private var currentDrawable: Drawable? = null

    init {
        scaleType = ScaleType.CENTER_CROP
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun setSourceUri(uri: String?) {
        val normalized = uri?.trim()?.takeIf { it.isNotEmpty() }
        if (normalized == currentUri) return
        currentUri = normalized
        reload()
    }

    fun setPlaying(next: Boolean) {
        if (playing == next) return
        playing = next
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val anim = currentDrawable as? AnimatedImageDrawable
            if (anim != null) {
                if (next) {
                    anim.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
                    if (isAttachedToWindow) anim.start()
                } else {
                    anim.stop()
                    // Re-decode frame 0 as a static bitmap so Reduce Motion deterministically holds frame 0.
                    reload()
                }
                return
            }
            if (next && currentUri != null) {
                // Previously held static frame 0 while paused; reload animated drawable now.
                reload()
                return
            }
        }
        if (currentDrawable == null && currentUri != null) {
            reload()
        }
    }

    fun release() {
        generation.incrementAndGet()
        stopCurrent()
        setImageDrawable(null)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && playing) {
            (currentDrawable as? AnimatedImageDrawable)?.start()
        }
    }

    override fun onDetachedFromWindow() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            (currentDrawable as? AnimatedImageDrawable)?.stop()
        }
        super.onDetachedFromWindow()
    }

    private fun stopCurrent() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            (currentDrawable as? AnimatedImageDrawable)?.stop()
        }
        currentDrawable = null
    }

    private fun resolveAppPrivateFile(uriString: String): File? {
        val parsed = runCatching { Uri.parse(uriString) }.getOrNull() ?: return null
        if (parsed.scheme != "file") return null
        val path = parsed.path?.takeIf { it.isNotBlank() } ?: return null
        val candidate = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
        if (!candidate.isFile) return null
        val allowedRoots = listOfNotNull(
            runCatching { appContext.filesDir.canonicalFile }.getOrNull(),
            runCatching { appContext.cacheDir.canonicalFile }.getOrNull(),
        )
        val withinPrivateStorage = allowedRoots.any { root ->
            candidate.path == root.path || candidate.path.startsWith(root.path + File.separator)
        }
        return candidate.takeIf { withinPrivateStorage }
    }

    private fun reload() {
        val token = generation.incrementAndGet()
        val uriString = currentUri
        if (uriString == null) {
            stopCurrent()
            setImageDrawable(null)
            return
        }
        val shouldPlay = playing
        DECODER_POOL.execute {
            val file = resolveAppPrivateFile(uriString)
            val decoded: Drawable? = if (file != null) decodeDrawable(file, shouldPlay) else null
            post {
                if (generation.get() != token) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        (decoded as? AnimatedImageDrawable)?.stop()
                    }
                    return@post
                }
                stopCurrent()
                currentDrawable = decoded
                setImageDrawable(decoded)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && decoded is AnimatedImageDrawable) {
                    decoded.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
                    if (playing && isAttachedToWindow) {
                        decoded.start()
                    } else {
                        decoded.stop()
                    }
                }
            }
        }
    }

    private fun decodeDrawable(file: File, allowAnimation: Boolean): Drawable? = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val source = ImageDecoder.createSource(file)
            val listener = ImageDecoder.OnHeaderDecodedListener { decoder, info, _ ->
                val width = info.size.width
                val height = info.size.height
                val longest = maxOf(width, height)
                if (longest > MAX_EDGE_PX && width > 0 && height > 0) {
                    val scale = MAX_EDGE_PX.toFloat() / longest.toFloat()
                    decoder.setTargetSize(
                        maxOf(1, (width * scale).toInt()),
                        maxOf(1, (height * scale).toInt()),
                    )
                }
            }
            if (allowAnimation) {
                ImageDecoder.decodeDrawable(source, listener)
            } else {
                // Decode frame 0 as a static bitmap when Reduce Motion / pause is active.
                BitmapDrawable(resources, ImageDecoder.decodeBitmap(source, listener))
            }
        } else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, bounds)
            val longest = maxOf(bounds.outWidth, bounds.outHeight)
            var sample = 1
            while (longest / sample > MAX_EDGE_PX) sample *= 2
            val opts = BitmapFactory.Options().apply { inSampleSize = sample }
            BitmapFactory.decodeFile(file.absolutePath, opts)?.let { BitmapDrawable(resources, it) }
        }
    }.getOrNull()

    companion object {
        private const val MAX_EDGE_PX = 2048
        private val DECODER_POOL = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "rurea-call-bg-decoder").apply { isDaemon = true }
        }
    }
}
