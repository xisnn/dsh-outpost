package com.dshpocket.agent

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.dshpocket.SplashActivity
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executor

/**
 * 双品牌桌面身份：原生桌面主图标 / 软件名切换 + 用户自定义图片与名字。
 *
 * Android 不允许运行期改写已签名 APK 的主图标像素与桌面文字，因此这里提供两条官方路径：
 *   1. 内置预设品牌 —— 通过 `<activity-alias>` 启用/停用，真实改变系统桌面的图标与名字；
 *   2. 任意自选图片 + 任意自填名字 —— 通过 `ShortcutManagerCompat.requestPinShortcut`
 *      生成一个专属桌面入口，不伪装成主图标。
 *
 * 内部 Intent（通知回跳、无障碍、悬浮窗、助理会话）始终直接指向 `MainActivity`，
 * 与启动别名无关，因此切换别名不会造成任何断链。
 */
internal class BrandLauncher(private val react: ReactApplicationContext, private val io: Executor) : BaseActivityEventListener() {

    private val brandPrefs = react.getSharedPreferences("outpost-brand", Context.MODE_PRIVATE)

    private data class Alias(val brand: String, val component: ComponentName)

    // Alias classes live in the Gradle `namespace` (com.dshpocket), not the applicationId,
    // so the ComponentName must pair the application package with the namespace-qualified class.
    // The class name is read from this module's own R class so it can never drift from the manifest.
    private val aliases: List<Alias> = listOf(
        Alias("rurea", ComponentName(react.packageName, "com.dshpocket.LauncherRurea")),
        Alias("hotaru", ComponentName(react.packageName, "com.dshpocket.LauncherHotaru")),
    )

    init {
        // Fail loudly at construction if an alias is not declared, rather than silently
        // leaving the launcher on the previous brand.
        val pm = react.packageManager
        aliases.forEach { alias ->
            check(pm.getComponentEnabledSetting(alias.component) != PackageManager.COMPONENT_ENABLED_STATE_DEFAULT ||
                runCatching { pm.getActivityInfo(alias.component, PackageManager.MATCH_DISABLED_COMPONENTS) }.isSuccess) {
                "桌面启动别名未声明：${alias.component.flattenToShortString()}"
            }
        }
    }

    private var pendingPick: Promise? = null
    private var pendingBuddy: String? = null
    @Volatile private var closed = false

    init { react.addActivityEventListener(this) }

    fun close() {
        closed = true
        react.removeActivityEventListener(this)
        react.runOnUiQueueThread {
            pendingPick?.reject("BRAND_PICKER_CLOSED", "图片选择已结束")
            pendingPick = null
        }
    }

    // ── 启动别名 ────────────────────────────────────────────────────────

    /** 当前启用的启动别名品牌；一个都没启用时返回 null。 */
    fun activeBrand(): String? = synchronized(aliasLock) {
        brandPrefs.getString("selectedBrand", null)?.takeIf { value -> aliases.any { it.brand == value } }
            ?: aliases.firstOrNull(::enabled)?.brand
    }

    private fun enabled(alias: Alias): Boolean {
        val pm = react.packageManager
        return when (pm.getComponentEnabledSetting(alias.component)) {
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> pm.getActivityInfo(alias.component, PackageManager.MATCH_DISABLED_COMPONENTS).enabled
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            else -> false
        }
    }

    fun switchBrand(brand: String): Boolean = synchronized(aliasLock) {
        val target = aliases.firstOrNull { it.brand == brand } ?: error("未知的桌面品牌")
        val others = aliases.filter { it != target }
        if (enabled(target) && others.none(::enabled)) return@synchronized true
        val pm = react.packageManager
        val changes = listOf(target to PackageManager.COMPONENT_ENABLED_STATE_ENABLED) +
            others.map { it to PackageManager.COMPONENT_ENABLED_STATE_DISABLED }
        if (Build.VERSION.SDK_INT >= 33) {
            pm.setComponentEnabledSettings(changes.map { (alias, state) ->
                PackageManager.ComponentEnabledSetting(alias.component, state, PackageManager.DONT_KILL_APP)
            })
        } else {
            for ((alias, state) in changes) pm.setComponentEnabledSetting(alias.component, state, PackageManager.DONT_KILL_APP)
        }
        check(brandPrefs.edit().putString("selectedBrand", brand).commit())
        true
    }

    // ── 自定义图片导入 ──────────────────────────────────────────────────

    fun pickIcon(promise: Promise, buddy: String? = null) = react.runOnUiQueueThread {
        if (closed) { promise.reject("BRAND_PICKER_CLOSED", "图片选择已结束"); return@runOnUiQueueThread }
        if (pendingPick != null) { promise.reject("PICKER_BUSY", "图片选择器已打开"); return@runOnUiQueueThread }
        try {
            val activity = requireNotNull(react.currentActivity) { "请打开外观与品牌设置页" }
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE)
            pendingBuddy = buddy
            pendingPick = promise
            activity.startActivityForResult(intent, REQUEST_PICK)
        } catch (failure: Exception) {
            pendingPick = null
            promise.reject("BRAND_PICKER", failure)
        }
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_PICK) return
        val promise = pendingPick ?: return
        val buddy = pendingBuddy
        pendingBuddy = null
        pendingPick = null
        if (resultCode != Activity.RESULT_OK) { promise.resolve(null); return }
        val work = Runnable {
            try {
                if (buddy != null) check(AgentRuntime.get(react, buddy).buddyId == buddy)
                promise.resolve(importIcon(requireNotNull(data?.data), buddy))
            } catch (failure: Exception) {
                promise.reject("BRAND_ICON", failure.message ?: "无法读取所选图片", failure)
            }
        }
        try { io.execute(work) } catch (e: java.util.concurrent.RejectedExecutionException) {
            promise.reject("BRAND_PICKER_CLOSED", e)
        }
    }

    /**
     * 把用户所选图片安全缩放后拷贝到应用私有目录，返回 `file://` URI。
     *
     * 安全边界：只接受外部文档提供方（拒绝本应用私有文件），只接受位图 MIME，
     * 读取字节数有上限，解码后的像素总量也有上限，最终只落一张重新编码的 PNG。
     */
    private fun importIcon(source: Uri, buddy: String?): String {
        val uri = react.externalDocument(source)
        val resolver = react.contentResolver
        val declared = resolver.getType(uri)
        require(declared != null && declared.startsWith("image/")) { "请选择图片文件" }
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
        require(name == null || !name.contains('\u0000')) { "图片文件名无效" }

        val sourceFile = File.createTempFile("avatar-", ".image", react.cacheDir)
        val decoded = java.io.RandomAccessFile(sourceFile, "rw").use { scratch ->
            // Keep a single bounded snapshot even when the document provider cannot seek.
            check(sourceFile.delete()) { "无法准备图像缓存" }
            requireNotNull(resolver.openInputStream(uri)).use { input ->
                val buffer = ByteArray(16 * 1024)
                var size = 0L
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    size += count
                    require(size <= MAX_SOURCE_BYTES) { "图片过大，请选择 12 MB 以内的图片" }
                    scratch.write(buffer, 0, count)
                }
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            scratch.seek(0)
            BitmapFactory.decodeFileDescriptor(scratch.fd, null, bounds)
            require(bounds.outWidth > 0 && bounds.outHeight > 0) { "无法识别所选图片" }
            require(bounds.outWidth.toLong() * bounds.outHeight <= MAX_SOURCE_PIXELS) { "图片分辨率过高，请选择更小的图片" }
            scratch.seek(0)
            BitmapFactory.decodeFileDescriptor(scratch.fd, null, BitmapFactory.Options().apply {
                inSampleSize = sampleSizeFor(bounds.outWidth, bounds.outHeight, ICON_PX)
            }) ?: error("无法解码所选图片")
        }
        try {
            val scaled = Bitmap.createScaledBitmap(decoded, ICON_PX, ICON_PX, true)
            try {
                val target = buddy?.let { BuddyFiles.directory(react, it) } ?: File(react.filesDir, "brand")
                target.mkdirs()
                val file = File(target, if (buddy == null) "custom-icon.png" else "avatar.png")
                val temporary = File.createTempFile("avatar-", ".png", target)
                try {
                    FileOutputStream(temporary).use { check(scaled.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    android.system.Os.rename(temporary.path, file.path)
                } finally { temporary.delete() }
                return Uri.fromFile(file).buildUpon().appendQueryParameter("revision", java.util.UUID.randomUUID().toString()).build().toString()
            } finally { if (scaled !== decoded) scaled.recycle() }
        } finally { decoded.recycle() }
    }

    private fun sampleSizeFor(width: Int, height: Int, target: Int): Int {
        var sample = 1
        while ((width / sample >= target * 2 && height / sample >= target * 2) ||
            (width / sample).toLong() * (height / sample) > 2_000_000) sample *= 2
        return sample
    }

    // ── 专属桌面快捷方式 ────────────────────────────────────────────────

    /**
     * 把「自选图片 + 自填名字」作为专属图标发送到桌面。
     *
     * 图标使用用户自选图片（没有则用当前品牌的官方图标）；入口始终指向 SplashActivity，
     * 因此与启动别名状态无关。
     */
    fun requestPinnedShortcut(name: String, iconUri: String?): Boolean {
        val label = name.trim().takeIf { it.isNotEmpty() } ?: error("请填写快捷方式名称"
        )
        require(label.codePointCount(0, label.length) <= MAX_LABEL) { "名称过长，请控制在 $MAX_LABEL 个字符以内" }
        require(label.none { it.isISOControl() }) { "名称包含不支持的字符" }
        val activity = requireNotNull(react.currentActivity) { "请在应用前台操作" }
        require(ShortcutManagerCompat.isRequestPinShortcutSupported(react)) { "当前桌面不支持添加快捷方式" }

        val bitmap = iconUri?.let { loadBitmap(it) } ?: officialBitmap()
        val icon = IconCompat.createWithBitmap(bitmap)
        val intent = Intent(Intent.ACTION_MAIN).setComponent(ComponentName(react, SplashActivity::class.java))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val shortcut = ShortcutInfoCompat.Builder(react, "brand-${System.currentTimeMillis()}")
            .setShortLabel(label)
            .setLongLabel(label)
            .setIcon(icon)
            .setIntent(intent)
            .build()
        return ShortcutManagerCompat.requestPinShortcut(react, shortcut, null)
    }

    private fun loadBitmap(uri: String): Bitmap {
        val parsed = Uri.parse(uri)
        require(parsed.scheme == "file" && parsed.path?.startsWith(react.filesDir.absolutePath) == true) { "仅支持应用内保存的自定义头像" }
        val decoded = requireNotNull(BitmapFactory.decodeFile(parsed.path)) { "自定义头像已失效，请重新选择" }
        require(decoded.width.toLong() * decoded.height.toLong() <= MAX_SOURCE_PIXELS) { "自定义头像尺寸异常" }
        return roundedShortcutBitmap(decoded)
    }

    /** 当前品牌官方图标（桌面别名用的同一张 mipmap）。 */
    private fun officialBitmap(): Bitmap {
        val brand = activeBrand() ?: "rurea"
        val resId = if (brand == "hotaru") com.dshpocket.R.mipmap.ic_launcher_hotaru else com.dshpocket.R.mipmap.ic_launcher
        val drawable = requireNotNull(react.getDrawable(resId)) { "无法读取内置图标" }
        val bitmap = Bitmap.createBitmap(ICON_PX, ICON_PX, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, ICON_PX, ICON_PX)
        drawable.draw(canvas)
        return bitmap
    }

    /** 快捷方式图标裁成圆角方形，与系统桌面图标的视觉圆角保持一致。 */
    private fun roundedShortcutBitmap(source: Bitmap): Bitmap {
        val output = Bitmap.createBitmap(ICON_PX, ICON_PX, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        val radius = ICON_PX * 0.22f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        canvas.drawRoundRect(RectF(Rect(0, 0, ICON_PX, ICON_PX)), radius, radius, paint)
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(source, Rect(0, 0, source.width, source.height), Rect(0, 0, ICON_PX, ICON_PX), paint)
        if (source !== output) source.recycle()
        return output
    }

    /** 清除已保存的自定义头像文件。 */
    fun clearCustomIcon() {
        File(react.filesDir, "brand/custom-icon.png").delete()
    }

    internal data class OverlayBrandPalette(
        val brandId: String,
        val ink: Int,
        val secondaryInk: Int,
        val paper: Int,
        val cardSurface: Int,
        val onAccent: Int,
        val line: Int,
        val accent: Int,
        val accentWash: Int,
        val success: Int,
        val danger: Int,
        val amber: Int,
    )

    companion object {
        private val aliasLock = Any()
        private const val REQUEST_PICK = 19261
        private const val MAX_SOURCE_BYTES = 12L * 1024 * 1024
        private const val MAX_SOURCE_PIXELS = 64L * 1024 * 1024
        private const val ICON_PX = 512
        private const val MAX_LABEL = 24

        internal fun selectedBrandId(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences("outpost-brand", Context.MODE_PRIVATE)
            return if (prefs.getString("selectedBrand", null) == "hotaru") "hotaru" else "rurea"
        }

        internal fun overlayPalette(
            context: Context,
            dark: Boolean,
            light: Boolean,
            fallback: OverlayBrandPalette,
        ): OverlayBrandPalette {
            val brand = selectedBrandId(context)
            return if (brand == "hotaru") {
                if (dark) {
                    OverlayBrandPalette(
                        brandId = brand,
                        ink = android.graphics.Color.parseColor("#F6EDF1"),
                        secondaryInk = android.graphics.Color.parseColor("#BBA6B2"),
                        paper = android.graphics.Color.parseColor("#201A22"),
                        cardSurface = android.graphics.Color.parseColor("#2E232E"),
                        onAccent = android.graphics.Color.parseColor("#1F1219"),
                        line = 0x24FAE8F0,
                        accent = android.graphics.Color.parseColor("#E89AB8"),
                        accentWash = 0x2AE89AB8,
                        success = android.graphics.Color.parseColor("#7AB09B"),
                        danger = android.graphics.Color.parseColor("#EC9CB0"),
                        amber = android.graphics.Color.parseColor("#E5B56E"),
                    )
                } else {
                    OverlayBrandPalette(
                        brandId = brand,
                        ink = android.graphics.Color.parseColor("#2E1F27"),
                        secondaryInk = android.graphics.Color.parseColor("#6D5462"),
                        paper = android.graphics.Color.parseColor("#FDF8FA"),
                        cardSurface = android.graphics.Color.parseColor("#F8ECEF"),
                        onAccent = android.graphics.Color.parseColor("#FFFFFF"),
                        line = 0x24583448,
                        accent = android.graphics.Color.parseColor("#A1446E"),
                        accentWash = 0x1AA1446E,
                        success = android.graphics.Color.parseColor("#3A6B59"),
                        danger = android.graphics.Color.parseColor("#A63E52"),
                        amber = android.graphics.Color.parseColor("#8F5B1B"),
                    )
                }
            } else {
                fallback
            }
        }
    }
}
