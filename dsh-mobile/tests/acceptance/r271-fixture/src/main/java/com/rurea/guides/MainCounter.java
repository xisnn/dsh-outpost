package com.rurea.guides;

import android.app.Activity;
import android.os.Bundle;
import android.view.MotionEvent;
import android.widget.TextView;

public class MainCounter extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label = new TextView(this);
        label.setText("主屏触摸计数页");
        setContentView(label);
    }
    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (event.getAction() == MotionEvent.ACTION_DOWN) {
            android.content.SharedPreferences p = getSharedPreferences("counter", MODE_PRIVATE);
            p.edit().putInt("touches", p.getInt("touches", 0) + 1).commit();
        }
        return super.dispatchTouchEvent(event);
    }
}
