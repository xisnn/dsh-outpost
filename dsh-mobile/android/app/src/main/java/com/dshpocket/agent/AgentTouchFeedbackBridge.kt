package com.dshpocket.agent

import com.dshpocket.agent.core.AgentTouchEvent
import com.dshpocket.agent.core.AgentTouchTelemetry
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject

object AgentTouchFeedbackBridge {
    @Volatile private var react: ReactApplicationContext? = null
    @Volatile private var lastOverlay = 0L

    @JvmStatic fun attach(context: ReactApplicationContext) {
        react = context
        replay()
    }

    @JvmStatic fun setActive(value: Boolean) { if (value) replay() }

    @JvmStatic fun record(
        event: AgentTouchEvent,
    ) {
        val context = react ?: return
        val json = JSONObject().put("id", event.id).put("kind", event.kind.name.lowercase())
            .put("displayId", event.displayId).put("x", event.x).put("y", event.y)
            .put("label", event.label).put("timestamp", event.timestamp)
        event.toX?.let { json.put("toX", it) }
        event.toY?.let { json.put("toY", it) }
        context.runOnUiQueueThread {
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("agentTouchFeedback", json.toString())
        }
        if (event.displayId == 0 && System.currentTimeMillis() - lastOverlay > 120) {
            lastOverlay = System.currentTimeMillis()
            AgentOverlayController.showTouchFeedback(event)
        }
    }

    private fun replay() {
        AgentTouchTelemetry.snapshot().forEach { record(it) }
    }
}
