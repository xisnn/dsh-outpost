package com.example.rurea.r18fixture;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class FixtureActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(24, 24, 24, 24);
        for (String label : new String[]{"R18 · TOP", "Audio handover fixture", "R18 · BOTTOM"}) {
            TextView text = new TextView(this);
            text.setText(label);
            text.setTextSize(24);
            text.setGravity(Gravity.CENTER);
            layout.addView(text, new LinearLayout.LayoutParams(-1, 0, 1));
        }
        setContentView(layout);
    }
}
