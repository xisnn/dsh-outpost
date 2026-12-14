package com.example.rurea.r19fixture;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.view.View;
import android.widget.*;

public final class FixtureActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (getIntent().getBooleanExtra("canvas", false)) {
            setContentView(new View(this) {
                final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
                @Override protected void onDraw(Canvas canvas) {
                    canvas.drawColor(Color.WHITE);
                    paint.setColor(Color.BLACK);
                    paint.setTextSize(getWidth() / 15f);
                    canvas.drawText("Open Menu", 50, getHeight() * .32f, paint);
                    canvas.drawText("Password 4321", 50, getHeight() * .52f, paint);
                }
            });
            return;
        }
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView stateLabel = new TextView(this);
        stateLabel.setText("Ready");
        Button next = new Button(this); next.setText("Next"); next.setAllCaps(false);
        next.setOnClickListener(view -> view.postDelayed(() -> stateLabel.setText("Loaded"), 850));
        Button pay = new Button(this); pay.setText("Pay"); pay.setAllCaps(false);
        pay.setOnClickListener(view -> stateLabel.setText("Unwanted payment click"));
        layout.addView(next); layout.addView(pay); layout.addView(stateLabel);
        if (getIntent().getBooleanExtra("review", false)) {
            TextView confidential = new TextView(this); confidential.setText("456789"); confidential.setContentDescription("Verification code");
            Button masked = new Button(this); masked.setText("付款");
            layout.addView(confidential); layout.addView(masked);
        }
        setContentView(layout);
    }
}
