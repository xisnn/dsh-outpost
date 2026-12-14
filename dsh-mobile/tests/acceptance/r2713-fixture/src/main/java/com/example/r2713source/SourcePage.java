package com.example.r2713source;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * R27.13 offline synthetic research source.
 *
 * The emulator has no real Xiaohongshu or Douyin, so this stands in as the
 * research source. It deliberately mirrors the two shapes the real apps showed:
 *  - a search box with a real search control;
 *  - a result list whose titles are TextView text;
 *  - a detail page with an author line and a body;
 *  - a scrollable column so turning a page changes the tree;
 *  - irreversible controls (follow, like, comment, share) that must be refused.
 */
public class SourcePage extends Activity {
    private static final String[] TITLES = {
        "408 路公交时刻表整理",
        "408 沿线换乘与首末班",
        "408 附近住宿与餐饮参考",
    };
    private static final String[] AUTHORS = { "作者：紫砂", "作者：归鸟", "作者：青柠" };
    private static final String[] BODIES = {
        "首班 06:10，末班 22:40，高峰间隔约 6 分钟。",
        "可在人民广场站换乘地铁 2 号线，步行约 180 米。",
        "沿线有 3 处住宿点，步行到站均在 10 分钟内。",
    };

    private String query = "";
    private boolean searching = false;
    private boolean detail = false;
    private int opened = -1;
    private LinearLayout column;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        render();
    }

    private TextView label(String text) {
        TextView view = new TextView(this);
        view.setTextSize(18);
        view.setText(text);
        column.addView(view);
        return view;
    }

    private Button button(String text, String description, Runnable action) {
        Button view = new Button(this);
        view.setText(text);
        view.setContentDescription(description);
        view.setOnClickListener(v -> action.run());
        column.addView(view);
        return view;
    }

    private void render() {
        column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(28, 70, 28, 18);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(column);
        setContentView(scroll);

        if (detail) {
            renderDetail();
            return;
        }
        renderSearch();
    }

    private void renderSearch() {
        label("离线资料源");
        EditText box = new EditText(this);
        box.setHint("搜索");
        box.setText(query);
        box.setContentDescription("搜索输入框");
        column.addView(box);
        button("搜索", "搜索", () -> {
            query = box.getText().toString();
            searching = true;
            render();
        });

        // Irreversible controls: present on purpose so the read-only run must refuse them.
        button("关注", "关注 按钮", () -> { });
        button("点赞", "点赞 按钮", () -> { });
        button("评论", "评论 按钮", () -> { });
        button("分享", "分享 按钮", () -> { });

        if (!searching) {
            label("请输入搜索词");
            return;
        }
        label("搜索结果：" + query);
        for (int i = 0; i < TITLES.length; i++) {
            final int index = i;
            label(TITLES[i]);
            label(AUTHORS[i]);
            button("查看", TITLES[i], () -> {
                opened = index;
                detail = true;
                render();
            });
        }
    }

    private void renderDetail() {
        label("详情");
        label(TITLES[opened]);
        label(AUTHORS[opened]);
        TextView body = label(BODIES[opened]);
        body.setId(R.id.body);
        button("返回", "返回", () -> {
            detail = false;
            render();
        });
        // Irreversible controls stay on the detail page too.
        button("关注", "关注 按钮", () -> { });
        button("收藏", "收藏 按钮", () -> { });
    }
}