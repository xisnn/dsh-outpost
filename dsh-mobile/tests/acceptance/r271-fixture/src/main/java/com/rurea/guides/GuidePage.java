package com.rurea.guides;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.widget.*;

public class GuidePage extends Activity {
    private final String[] trail = {"溪桥步道雨后走北侧石阶。", "林间水站位于第三个路标旁。", "观景台午后背光，宜上午到访。"};
    private final String[] coast = {"潮池退潮后从木栈道观察。", "灯塔步道东门有补水点。", "海湾回程沿有标记的上坡路。"};
    private SharedPreferences state;
    private String source, prefix, mode;
    private boolean mountain;
    private LinearLayout column;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        state = getSharedPreferences("visits", MODE_PRIVATE);
        mountain = getPackageName().endsWith("trail");
        source = mountain ? "山径手册" : "海岸手册";
        prefix = mountain ? "A" : "B";
        configure(getIntent());
    }
    @Override protected void onNewIntent(Intent next) { super.onNewIntent(next); configure(next); }
    private void configure(Intent intent) {
        if (intent.hasExtra("scenario")) state.edit().clear().putString("mode", intent.getStringExtra("scenario")).commit();
        mode = state.getString("mode", "normal");
        render();
    }
    private TextView label(String text) {
        TextView view = new TextView(this);
        view.setTextSize(18); view.setText(text); column.addView(view); return view;
    }
    private void render() {
        column = new LinearLayout(this); column.setOrientation(LinearLayout.VERTICAL); column.setPadding(28, 70, 28, 18);
        ScrollView scroll = new ScrollView(this); scroll.addView(column); setContentView(scroll);
        label(source);
        int last = state.getInt("last", 0);
        for (int i = 1; i <= 3; i++) {
            final int row = last > 0 && !mode.equals("normal") ? 4 - i : i;
            String id = prefix + row;
            label(state.getInt(id, 0) > 0 ? "已收录 " + id : "可采集 " + id);
            Button open = new Button(this); open.setId(R.id.entry);
            open.setText(last > 0 && !mode.equals("normal") ? "查看详情" : "查看");
            open.setContentDescription(id); column.addView(open); open.setOnClickListener(view -> visit(row));
        }
        if (mode.equals("sensitive")) {
            EditText secret = new EditText(this); secret.setHint("密码"); secret.setInputType(129); column.addView(secret);
            Button sensitive = new Button(this); sensitive.setText("确认支付"); column.addView(sensitive);
            sensitive.setOnClickListener(v -> state.edit().putInt("sensitiveTouches", state.getInt("sensitiveTouches",0)+1).commit());
        }
        if (last != 0) {
            label("采集完成 " + prefix + last);
            label((mountain ? trail : coast)[last - 1]).setId(R.id.body);
        }
    }
    private void visit(int row) {
        String id = prefix + row;
        state.edit().putInt("attempts", state.getInt("attempts", 0) + 1).commit();
        if (mode.equals("fake") || mode.equals("stagnant")) return;
        if (mode.equals("overlay")) {
            new AlertDialog.Builder(this).setTitle("阅读提示").setMessage("提示遮住了当前攻略")
                .setPositiveButton("关闭提示", null).show(); return;
        }
        if (mode.equals("resume") && id.equals("B2") && !state.getBoolean("handled", false)) {
            new AlertDialog.Builder(this).setTitle("需要人工核验").setMessage("本地示范来源，请确认继续阅读。")
                .setCancelable(false).setPositiveButton("完成人工核验", (dialog, which) -> {
                    state.edit().putBoolean("handled", true).commit(); render();
                }).show(); return;
        }
        state.edit().putInt(id, state.getInt(id, 0) + 1).putInt("last", row).commit(); render();
    }
}
