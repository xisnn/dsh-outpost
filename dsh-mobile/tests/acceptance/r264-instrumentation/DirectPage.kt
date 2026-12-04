package com.dshpocket.acceptance

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.widget.*

/** Synthetic secondary-display page in the isolated test APK. */
class DirectPage : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val button = Button(this).apply {
            text = "Open sample form"
            setOnClickListener { text = "Tap received" }
        }
        list.addView(button)
        repeat(36) { i -> list.addView(TextView(this).apply { text = "Sample row $i"; textSize = 28f; setPadding(0, 20, 0, 20) }) }
        setContentView(ScrollView(this).apply { addView(list) })
    }
}

class SampleLogin : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        layout.addView(TextView(this).apply { text = "登录验证" })
        layout.addView(EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            hint = "请输入密码"
            showSoftInputOnFocus = false
        })
        layout.addView(Button(this).apply { text = "确认登录" })
        setContentView(layout)
    }
}
