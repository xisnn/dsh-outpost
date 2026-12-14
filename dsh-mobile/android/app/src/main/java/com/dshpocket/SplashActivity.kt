package com.dshpocket

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import android.widget.ImageView
import android.app.Activity
import androidx.core.content.ContextCompat

/**
 * 启动页：居中完整展示羽化原画（fitCenter），短暂停留后无缝切换至 MainActivity。
 *
 * 背景色采用 Rurea 宣纸粉白（@color/splash_background，Android 12+ 系统闪屏与
 * RN 开屏遮罩层均使用同一底色），系统闪屏 → 首帧 → RN 开屏动效之间零跳变。
 */
class SplashActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val openMain = Runnable { forwardToMain(intent) }

    private fun forwardToMain(source: Intent) {
        handler.removeCallbacks(openMain)
        val next = Intent(this, MainActivity::class.java)
        ShareInbox.forwardGrants(source, next)
        try {
            startActivity(next)
        } catch (error: SecurityException) {
            Log.w("RureaSplash", "URI grant handoff rejected; continuing without forwarded grant", error)
            Toast.makeText(this, "Share import failed. Please select the file again.", Toast.LENGTH_LONG).show()
        }
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
        finish()
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        setIntent(intent)
        // Forward every delivery, not just the latest intent when a splash timer expires.
        forwardToMain(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (ShareInbox.isShare(intent)) {
            // MainActivity's task owns the URI grants before this Activity finishes.
            forwardToMain(intent)
            return
        }

        val hotaru = getSharedPreferences("outpost-brand", MODE_PRIVATE).getString("selectedBrand", null) == "hotaru"
        val image = ImageView(this).apply {
            if (hotaru) setImageResource(R.drawable.splash_hotaru) else setImageResource(R.drawable.splash)
            scaleType = ImageView.ScaleType.FIT_CENTER
            setBackgroundColor(
                ContextCompat.getColor(this@SplashActivity, if (hotaru) R.color.splash_hotaru_background else R.color.splash_background)
            )
        }
        val splashColor = ContextCompat.getColor(this, if (hotaru) R.color.splash_hotaru_background else R.color.splash_background)
        window.statusBarColor = splashColor
        window.navigationBarColor = splashColor
        setContentView(image)

        handler.postDelayed(openMain, 260)
    }

    override fun onDestroy() {
        handler.removeCallbacks(openMain)
        super.onDestroy()
    }
}
