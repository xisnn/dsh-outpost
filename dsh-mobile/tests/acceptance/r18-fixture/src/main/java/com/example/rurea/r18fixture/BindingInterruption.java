package com.example.rurea.r18fixture;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import android.os.SystemClock;

/** Android temporarily suppresses other accessibility services while UiAutomation owns the binding. */
public final class BindingInterruption extends Instrumentation {
    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }
    @Override public void onStart() {
        getUiAutomation(0);
        SystemClock.sleep(16000);
        finish(Activity.RESULT_OK, new Bundle());
    }
}
