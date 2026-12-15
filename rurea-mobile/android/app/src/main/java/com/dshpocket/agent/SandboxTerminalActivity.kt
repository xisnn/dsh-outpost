package com.dshpocket.agent

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.dshpocket.agent.core.SandboxPackPolicy
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/** A foreground, user-operated terminal. Only the native page holds its input stream. */
class SandboxTerminalActivity : Activity() {
    private val closed = AtomicBoolean(false)
    private val writes = Executors.newSingleThreadExecutor()
    @Volatile private var shell: Process? = null
    @Volatile private var sizeFile: File? = null
    private lateinit var transcript: TextView
    private lateinit var scroll: ScrollView
    private lateinit var input: EditText
    private lateinit var state: TextView
    private val pending = StringBuilder()
    private var scheduled = false
    private var started = false
    private var cols = 80
    private var rows = 24
    private var bg = Color.WHITE
    private var card = Color.WHITE
    private var ink = Color.BLACK
    private var brand = Color.DKGRAY
    private var onBrand = Color.WHITE
    private var danger = Color.RED
    private var secondary = Color.DKGRAY
    private var darkMode = false
    private val ansi = Regex("\u001b\\[[0-?]*[ -/]*[@-~]")

    private fun dp(n: Int) = (resources.displayMetrics.density * n).roundToInt()
    private fun blend(fg: Int, bg: Int, alpha: Float): Int {
        val r = (Color.red(fg) * alpha + Color.red(bg) * (1f - alpha)).roundToInt().coerceIn(0, 255)
        val g = (Color.green(fg) * alpha + Color.green(bg) * (1f - alpha)).roundToInt().coerceIn(0, 255)
        val b = (Color.blue(fg) * alpha + Color.blue(bg) * (1f - alpha)).roundToInt().coerceIn(0, 255)
        return Color.rgb(r, g, b)
    }
    private fun surface(color: Int, radiusDp: Int = 14, strokeColor: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radiusDp).toFloat()
        if (strokeColor != null) setStroke(dp(1), strokeColor)
    }
    private fun label(value: String, size: Float, color: Int) = TextView(this).apply {
        text = value; textSize = size; setTextColor(color); gravity = Gravity.CENTER_VERTICAL
    }
    private fun pillButton(
        row: LinearLayout,
        title: String,
        fillColor: Int,
        textColor: Int,
        weight: Float = 1f,
        strokeColor: Int? = null,
        action: () -> Unit,
    ) {
        row.addView(label(title, 14f, textColor).apply {
            gravity = Gravity.CENTER
            minHeight = dp(44)
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = surface(fillColor, radiusDp = 12, strokeColor = strokeColor)
            isFocusable = true
            setOnClickListener { action() }
            contentDescription = title
        }, LinearLayout.LayoutParams(0, -2, weight).apply {
            setMargins(dp(4), dp(4), dp(4), dp(4))
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        fun color(key: String, fallback: String) = Color.parseColor(intent.getStringExtra(key) ?: fallback)
        darkMode = intent.getBooleanExtra("dark", false)
        bg = color("bg", "#FAF6F5"); card = color("card", "#FFFFFF"); ink = color("ink", "#282334")
        brand = color("brand", "#756497"); onBrand = color("onBrand", "#FFFFFF")
        danger = color("danger", "#A63E52"); secondary = color("secondary", "#5A526A")
        val stroke = blend(ink, bg, if (darkMode) 0.16f else 0.12f)
        val controlBg = blend(ink, bg, if (darkMode) 0.10f else 0.06f)
        val dangerBg = blend(danger, bg, if (darkMode) 0.22f else 0.11f)
        val brandBg = blend(brand, bg, if (darkMode) 0.22f else 0.10f)
        window.statusBarColor = bg; window.navigationBarColor = bg
        if (!darkMode) window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(10), dp(16), dp(10)); setBackgroundColor(bg) }
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            page.setOnApplyWindowInsetsListener { _, insets ->
                val safe = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.ime())
                page.setPadding(dp(16) + safe.left, dp(10) + safe.top, dp(16) + safe.right, dp(10) + safe.bottom); insets
            }
        }
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        top.addView(label("沙箱终端", 21f, ink).apply { setTypeface(Typeface.SERIF, Typeface.BOLD) }, LinearLayout.LayoutParams(0, dp(48), 3f))
        pillButton(top, "退出", controlBg, ink, weight = 1f, strokeColor = stroke, action = ::finish)
        page.addView(top)
        state = label("正在打开工作区…", 12.5f, brand).apply {
            typeface = Typeface.MONOSPACE
            setPadding(dp(12), dp(6), dp(12), dp(6))
            background = surface(brandBg, radiusDp = 999)
        }
        page.addView(state, LinearLayout.LayoutParams(-2, -2).apply { setMargins(0, dp(4), 0, dp(10)) })
        transcript = label("", 13.5f, ink).apply { typeface = Typeface.MONOSPACE; gravity = Gravity.TOP; setTextIsSelectable(true); setLineSpacing(dp(3).toFloat(), 1f) }
        scroll = ScrollView(this).apply { background = surface(card, radiusDp = 16, strokeColor = stroke); setPadding(dp(14), dp(12), dp(14), dp(12)); addView(transcript) }
        page.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        val controls = LinearLayout(this).apply { setPadding(0, dp(6), 0, dp(4)) }
        pillButton(controls, "清屏", controlBg, ink, strokeColor = stroke) { synchronized(pending) { pending.setLength(0) }; transcript.text = "" }
        pillButton(controls, "同步尺寸", controlBg, ink, strokeColor = stroke) { resize() }
        pillButton(controls, "中断", dangerBg, danger) { send("\u0003") }
        page.addView(controls)
        val command = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        input = EditText(this).apply {
            isSingleLine = true; imeOptions = EditorInfo.IME_ACTION_SEND; setTextColor(ink); setHintTextColor(secondary)
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            typeface = Typeface.MONOSPACE; textSize = 14.5f; hint = "输入命令"; background = surface(card, radiusDp = 12, strokeColor = stroke); setPadding(dp(14), 0, dp(14), 0)
            setOnEditorActionListener { _, _, event ->
                if (event == null || event.action == android.view.KeyEvent.ACTION_DOWN) submit(); true
            }
        }
        command.addView(input, LinearLayout.LayoutParams(0, dp(46), 3.6f).apply { setMargins(0, dp(4), dp(4), dp(4)) })
        pillButton(command, "发送", brand, onBrand, weight = 1.2f, action = ::submit)
        page.addView(command)
        page.isFocusableInTouchMode = true; setContentView(page); page.requestFocus()
        scroll.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            resize()
            if (!started) { started = true; start() }
        }
    }

    private fun submit() {
        val line = input.text.toString()
        if (shell == null) return
        if (line.isNotBlank() && SandboxPackPolicy.validateCommand(line, false, false) != null) {
            display("\n当前沙箱策略阻止了这条命令。\n"); return
        }
        send(line + "\n"); input.text.clear()
    }
    private fun send(text: String) {
        val p = shell ?: return
        if (!closed.get()) writes.execute { runCatching { if (!closed.get() && p.isAlive) { p.outputStream.write(text.toByteArray()); p.outputStream.flush() } } }
    }
    private fun resize() {
        cols = ((scroll.width - scroll.paddingLeft - scroll.paddingRight) / transcript.paint.measureText("M")).toInt().coerceIn(1, 512)
        rows = ((scroll.height - scroll.paddingTop - scroll.paddingBottom) / transcript.lineHeight.coerceAtLeast(1)).coerceIn(1, 512)
        val file = sizeFile ?: return
        val size = "$cols $rows\n"
        if (!closed.get()) writes.execute { runCatching { if (shell?.isAlive == true) file.writeText(size) } }
        state.text = "/workspace   ·   $cols × $rows   ·   离线"
    }
    private fun display(chunk: String) {
        synchronized(pending) {
            if (closed.get()) return
            pending.append(chunk)
            if (pending.length > 32768) pending.delete(0, pending.length - 32768)
            if (scheduled) return
            scheduled = true
        }
        runOnUiThread {
            val part = synchronized(pending) { pending.toString().also { pending.setLength(0); scheduled = false } }
            if (!closed.get()) {
                transcript.text = (transcript.text.toString() + part.replace("\r", "").replace(ansi, "")).takeLast(32768)
                scroll.post { scroll.scrollTo(0, transcript.height) }
            }
        }
    }
    private fun start() {
        val initialCols = cols; val initialRows = rows
        Thread({
            val host = AndroidLinuxSandbox.get(this)
            val runtime = AgentRuntime.get(this)
            val result = runCatching {
                host.terminal(runtime.threadId, initialCols, initialRows, closed::get, { p, size ->
                    shell = p; sizeFile = size; runOnUiThread { if (!closed.get()) resize() }
                }, ::display) { path -> runtime.outputs.recordSandboxFile(path) }
            }
            shell = null; sizeFile = null
            runOnUiThread {
                if (!closed.get()) {
                    input.isEnabled = false
                    state.text = when {
                        host.isPaused() -> "Rurea 已暂停，终端已关闭"
                        result.getOrNull() == 124 -> "已达到执行时限，终端已关闭"
                        result.isSuccess -> "终端已退出（${result.getOrNull()}）"
                        result.exceptionOrNull()?.message == "SANDBOX_BUSY" -> "沙箱正在执行任务，请稍后重新打开"
                        else -> "终端未就绪，请返回检查扩展包与自检状态"
                    }
                }
            }
        }, "sandbox-terminal").apply { isDaemon = true; start() }
    }
    override fun finish() { closed.set(true); super.finish(); overridePendingTransition(0, 0) }
    override fun onStop() { super.onStop(); if (!isFinishing) finish() }
    override fun onDestroy() { closed.set(true); writes.shutdownNow(); super.onDestroy() }
}
