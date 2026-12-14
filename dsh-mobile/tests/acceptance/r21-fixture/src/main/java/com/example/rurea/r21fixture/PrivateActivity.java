package com.example.rurea.r21fixture;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;

public final class PrivateActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        int inset = (int) (24 * getResources().getDisplayMetrics().density);
        column.setPadding(inset, inset * 2, inset, inset);
        if (getIntent().getBooleanExtra("article", false)) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            android.widget.TextView article = new android.widget.TextView(this);
            article.setText("Protected reading page");
            column.addView(article);
            setContentView(column);
            return;
        }
        EditText password = new EditText(this);
        password.setHint("Fixture password");
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        column.addView(password);
        setContentView(column);
    }
}
