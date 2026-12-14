package com.dshpocket

/** MainActivity writes on the UI thread. Overlay callbacks also read this off-thread. */
internal object AppForegroundTracker {
    @Volatile var isForeground = false
}
