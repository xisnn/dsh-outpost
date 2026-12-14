package com.dshpocket.agent.background;

import android.view.Surface;

interface IBackgroundDisplayService {
    int createDisplay(in Surface surface, int width, int height, int dpi) = 1;
    void launchComponent(int displayId, String component) = 2;
    void releaseDisplay(int displayId) = 3;
    String info() = 4;
    void injectKey(int displayId, String key) = 5;
    void injectText(int displayId, String text) = 6;
    void openShortcut(int displayId, String packageName, String uri) = 7;
    void injectGesture(int displayId, int x, int y, int toX, int toY, int durationMs, boolean longPress) = 8;
    void launchShare(int displayId, String packageName, String action, String uri, String mime) = 9;
    void injectTap(int displayId, int x, int y) = 10;
    int topTaskId(int displayId) = 11;
    String packageOfTask(int taskId) = 12;
    int displayOfTask(int taskId) = 13;
    String moveTaskToDisplay(int taskId, int targetDisplayId) = 14;
    String ensureAccessibilityEnabled(String componentName) = 15;
    String restartAccessibility(String componentName, long gapMs) = 16;
    String getAudioMode(String packageName) = 17;
    String setAudioMode(String packageName, String mode) = 18;
    // R27.9.8 本机系统助手：把一段纯文本以 ACTION_SEND(text/plain) 投到后台副屏的
    // 指定组件（小米超级小爱 ShareReceiverActivity）。与 launchShare 的区别是不带
    // EXTRA_STREAM，走 EXTRA_TEXT，且用 -n 精确指定组件。
    String launchTextShare(int displayId, String component, String text) = 19;

    String accessibilityRepairState() = 20;
    void setAccessibilityRepairEnabled(boolean enabled) = 21;
    void setAccessibilityRepairConfig(boolean enabled, boolean priorGrantAuthorized, boolean tcpKeepaliveAllowed) = 22;

    void destroy() = 16777114;
}
