package com.example.rurea.r21fixture;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public final class ReaderActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView scroll = new ScrollView(this);
        scroll.setContentDescription("Saved articles list");
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        int inset = (int) (24 * getResources().getDisplayMetrics().density);
        column.setPadding(inset, inset * 2, inset, inset);
        TextView title = new TextView(this);
        title.setText("R21 Reader · Saved articles");
        title.setTextSize(23);
        column.addView(title);
        addButton(column, "Open favorites", view -> title.setText("Favorites opened"));
        addButton(column, "Accidental tap", view -> title.setText("Accidental selection"));
        addButton(column, "Open private form", view -> startActivity(new Intent(this, PrivateActivity.class)));
        for (String article : new String[] {"Garden journal", "Moon atlas", "Train notes", "Coast walk", "Morning pages", "Window garden", "Rainy market", "Paper folding", "Forest trail", "Orchard diary", "River maps", "Mountain herbs", "Reading index"}) {
            addButton(column, article, view -> title.setText(article + " opened"));
        }
        addButton(column, "Open protected article", view -> startActivity(new Intent(this, PrivateActivity.class).putExtra("article", true)));
        for (String article : new String[] {"Field guide", "Winter birds", "Town library", "Lake walk", "Shelf notes", "Dawn chorus"}) {
            addButton(column, article, view -> title.setText(article + " opened"));
        }
        scroll.addView(column);
        setContentView(scroll);
    }

    private void addButton(LinearLayout column, String label, View.OnClickListener onClick) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(onClick);
        column.addView(button);
    }
}
