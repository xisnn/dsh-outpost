package com.dshpocket.agent.core

/**
 * R27.13 irreversible-action hard denial.
 *
 * The word list is code, not prompt text: a run cannot talk its way past it.
 * Payment is never released. Numeric keypad editing on price or stock fields is
 * blocked separately, because it changes a number a person will later pay.
 *
 * A one-time consent releases exactly one step: the next call that matches the
 * granted tool and arguments, and only while the screen is still the one the
 * user looked at.
 */
object IrreversibleActionPolicy {

    const val IRREVERSIBLE_DENIED = "IRREVERSIBLE_ACTION_DENIED"
    const val NUMERIC_KEYPAD_DENIED = "NUMERIC_KEYPAD_EDIT_DENIED"
    const val PAYMENT_DENIED = "PAYMENT_HARD_DENIED"

    /** Labels that mean "this writes something other people will see or keep". */
    val DENY_LABELS: List<String> = listOf(
        "评论", "寫評論", "写评论", "回复", "回覆", "转发", "轉發", "关注", "關注", "取关", "取消关注",
        "分享", "私信", "私訊", "下载", "下載", "踩", "AI 解析", "AI解析", "继续追问", "繼續追問",
        "发消息", "發消息", "发私信", "删除", "刪除", "提交", "发送", "發送", "发布", "發布",
        "comment", "reply", "repost", "forward", "follow", "unfollow", "share", "message", "dm",
        "download", "dislike", "thumb down", "downvote", "ask ai", "ai summary", "continue asking",
        "send", "post", "publish", "submit", "delete",
    )

    /** Price and stock editing: a number a person will later be charged for. */
    val NUMERIC_EDIT_LABELS: List<String> = listOf(
        "价格", "價格", "单价", "單價", "库存", "庫存", "数量", "數量", "金额", "金額", "售价", "售價",
        "price", "unit price", "stock", "inventory", "quantity", "amount",
    )

    private val KEYPAD_CLASSES = listOf("keyboard", "numpad", "numeric", "digit", "calculator")

    private fun normalize(value: String): String =
        value.lowercase().replace(Regex("[\\s\\p{P}\\p{S}]+"), " ")

    /** True when the label names an action that cannot be taken back. */
    fun isIrreversibleLabel(value: String?): Boolean {
        if (value.isNullOrBlank()) return false
        val text = normalize(value)
        return DENY_LABELS.any { label ->
            val needle = normalize(label)
            needle.isNotEmpty() && text.contains(needle)
        }
    }

    /** True when any of the labels on the target names an irreversible action. */
    fun isIrreversibleTarget(labels: List<String?>): Boolean = labels.any(::isIrreversibleLabel)

    /**
     * The gate used before an action runs.
     *
     * Only a short, action-shaped label counts. A long card description that
     * happens to mention a comment count stays tappable, while the control that
     * actually writes stays refused.
     */
    fun isIrreversibleActionTarget(labels: List<String?>): Boolean = labels.any { label ->
        if (label.isNullOrBlank()) return@any false
        val text = normalize(label)
        if (text.length > MAX_ACTION_LABEL_LENGTH) return@any false
        DENY_LABELS.any { needle ->
            val normalized = normalize(needle)
            normalized.isNotEmpty() && text.contains(normalized)
        }
    }

    const val MAX_ACTION_LABEL_LENGTH = 16

    /**
     * Numeric keypad editing on a price or stock field.
     *
     * [editable] is the target being an input; [keypadPresent] says a numeric
     * keypad is on screen; [labels] are the target's text, description, hint and
     * resource id.
     */
    fun isNumericKeypadEditing(editable: Boolean, keypadPresent: Boolean, labels: List<String?>): Boolean {
        if (!editable) return false
        val joined = labels.filterNotNull().joinToString(" ") { normalize(it) }
        val priceOrStock = NUMERIC_EDIT_LABELS.any { label ->
            val needle = normalize(label)
            needle.isNotEmpty() && joined.contains(needle)
        }
        if (!priceOrStock) return false
        return keypadPresent || labels.filterNotNull().any { label ->
            KEYPAD_CLASSES.any { keypad -> normalize(label).contains(keypad) }
        }
    }

    /** A numeric keypad is on screen when any visible class name says so. */
    fun keypadPresent(classNames: List<String>): Boolean =
        classNames.any { name -> KEYPAD_CLASSES.any { keypad -> normalize(name).contains(keypad) } }

    /** Tools a read-only run may keep. Everything else is trimmed before the model sees it. */
    val READ_ONLY_TOOLS: Set<String> = setOf(
        "phone_screen", "phone_screenshot", "phone_describe", "phone_locate", "phone_confirm",
        "phone_apps", "app_catalog_search", "phone_open", "app_shortcut_open",
        "phone_tap", "phone_tap_xy", "phone_gesture", "phone_type", "phone_scroll", "phone_key",
        "phone_wait_for", "phone_device_info", "phone_clipboard_read",
        "web_search", "web_fetch", "workspace_read", "workspace_list", "memory_search",
        "app_playbook_get", "read_skill",
    )

    /** Tools that write something outward; trimmed from a read-only run. */
    val WRITE_TOOLS: Set<String> = setOf(
        "phone_share", "phone_share_file", "phone_open_url", "phone_clipboard_write", "phone_remind",
        "workspace_write", "workspace_append", "workspace_export_public", "workspace_export_media",
        "memory_save", "phone_gallery_copy_to_workspace",
    )

    /** Keep only the tools a read-only run may use. */
    fun trimForReadOnly(toolNames: Collection<String>): List<String> =
        toolNames.filter { it in READ_ONLY_TOOLS && it !in WRITE_TOOLS }.distinct().sorted()

    /** Unattended or non-phone-originated runs refuse payment and irreversible actions outright. */
    fun deniesForUnattended(toolName: String, labels: List<String?>, paymentPackage: Boolean): String? = when {
        paymentPackage -> PAYMENT_DENIED
        toolName in WRITE_TOOLS -> IRREVERSIBLE_DENIED
        isIrreversibleTarget(labels) -> IRREVERSIBLE_DENIED
        else -> null
    }

    /**
     * One consent, one step.
     *
     * A grant covers the next call whose tool and arguments match it, and only
     * while the screen fingerprint still equals the one the user approved on.
     * Anything else, or a second matching call, is refused.
     */
    class OneShotConsent {
        data class Grant(
            val toolName: String,
            val digest: String,
            val screenFingerprint: String,
            val at: Long,
        )

        private var grant: Grant? = null

        fun grant(toolName: String, arguments: Map<String, Any?>, screenFingerprint: String, at: Long) {
            grant = Grant(toolName, digestArguments(arguments), screenFingerprint, at)
        }

        fun pending(): Grant? = grant

        fun clear() {
            grant = null
        }

        /**
         * Consume the grant when this exact call is the one that was approved.
         * Returns null when the call may proceed, otherwise the denial code.
         */
        fun consume(
            toolName: String,
            arguments: Map<String, Any?>,
            screenFingerprint: String,
            now: Long,
            ttlMs: Long = DEFAULT_TTL_MS,
        ): String? {
            val current = grant ?: return IRREVERSIBLE_DENIED
            if (now - current.at > ttlMs) {
                grant = null
                return IRREVERSIBLE_DENIED
            }
            if (current.toolName != toolName) return IRREVERSIBLE_DENIED
            if (current.digest != digestArguments(arguments)) return IRREVERSIBLE_DENIED
            // The step must still be happening on the screen the user approved.
            if (current.screenFingerprint != screenFingerprint) return IRREVERSIBLE_DENIED
            grant = null
            return null
        }

        companion object {
            const val DEFAULT_TTL_MS = 120_000L
        }
    }
}