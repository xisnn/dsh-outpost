package com.dshpocket.agent.core

/**
 * R27.13 screenshot history.
 *
 * A screenshot is produced by a tool call, never by a timer, and it is attached
 * only when the tree is not good enough. Each one enters the history as its own
 * message carrying a screenshot id, so the ledger can hold a reference instead
 * of pixels.
 *
 * When the provider's image ceiling is reached the oldest images become
 * placeholders. The most recent ones stay recallable by id.
 */
object ScreenshotHistory {

    const val PLACEHOLDER = "[earlier screenshot replaced by a placeholder; ask for it by id]"

    /** How many recent screenshots can still be looked at again. */
    const val RECALLABLE = 20

    data class Shot(
        val id: String,
        val at: Long,
        val image: ModelImagePart,
        val placeholder: Boolean = false,
    )

    class History(
        private val maxImages: Int = DEFAULT_MAX_IMAGES,
        private val recallable: Int = RECALLABLE,
    ) {
        private val shots = ArrayDeque<Shot>()
        private var counter = 0

        /** Store one screenshot and return its id. */
        fun add(image: ModelImagePart, at: Long = System.currentTimeMillis()): String {
            counter += 1
            val id = "shot" + counter
            shots.addLast(Shot(id, at, image))
            prune()
            return id
        }

        private fun prune() {
            var live = shots.count { !it.placeholder }
            while (live > maxImages) {
                val oldest = shots.firstOrNull { !it.placeholder } ?: break
                val index = shots.indexOf(oldest)
                val replaced = oldest.copy(image = ModelImagePart("text/plain", ""), placeholder = true)
                val list = shots.toMutableList()
                list[index] = replaced
                shots.clear()
                shots.addAll(list)
                live -= 1
            }
            while (shots.size > recallable) shots.removeFirst()
        }

        fun ids(): List<String> = shots.map { it.id }

        fun liveCount(): Int = shots.count { !it.placeholder }

        fun placeholderCount(): Int = shots.count { it.placeholder }

        /** Look at a recent screenshot again by id. */
        fun recall(id: String): ModelImagePart? =
            shots.lastOrNull { it.id == id && !it.placeholder }?.image

        fun shots(): List<Shot> = shots.toList()

        fun clear() {
            shots.clear()
            counter = 0
        }

        companion object {
            /** A conservative default that stays under common provider image ceilings. */
            const val DEFAULT_MAX_IMAGES = 8
        }
    }

    /**
     * Whether a screenshot should be attached at all.
     *
     * [treeGoodEnough] true means the tree already answers the question and no
     * image is sent, which keeps the prompt prefix stable.
     */
    fun shouldAttach(treeGoodEnough: Boolean, protectedScreen: Boolean, paymentPackage: Boolean): Boolean =
        !treeGoodEnough && !protectedScreen && !paymentPackage

    /** Screenshots are captured by a tool call, never on a timer. */
    const val CAPTURE_TRIGGER = "tool_call"
}