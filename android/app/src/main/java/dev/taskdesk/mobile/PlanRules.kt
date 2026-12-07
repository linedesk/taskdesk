package dev.taskdesk.mobile

import dev.taskdesk.mobile.api.ChatEvent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * The agent's step list (Claude Code's TaskCreate/TaskUpdate, TodoWrite in older CLIs), read from the chat's tool events:
 * the same rules as web/plan.ts and ios/Taskdesk/Plan.swift, checked by the same cases (web/plan.cases.json,
 * PlanRulesTest). The phone listener sends these tools' input as `args` and their result (server/mobile.ts slimEvents).
 * Pure.
 */
object PlanRules {
    enum class Status(val wire: String) { PENDING("pending"), IN_PROGRESS("in_progress"), COMPLETED("completed") }
    data class Item(val id: String, val content: String, val activeForm: String?, val status: Status) {
        /** What the step does right now while in progress, else its name. */
        val text: String get() = if (status == Status.IN_PROGRESS && !activeForm.isNullOrEmpty()) activeForm else content
    }
    /** What the rules read of a chat event. */
    data class Ev(val kind: String, val name: String?, val args: String?, val result: String?, val hidden: Boolean = false)
    data class Head(val done: Int, val of: Int, val index: Int)

    val TOOLS = setOf("TodoWrite", "TaskCreate", "TaskUpdate")
    private val json = Json { ignoreUnknownKeys = true }

    private fun str(o: JsonObject, k: String): String? = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    /** Like JS String(v): a number or a string as text. */
    private fun text(o: JsonObject, k: String): String? = (o[k] as? JsonPrimitive)?.contentOrNull
    private fun status(v: String?): Status? = Status.entries.firstOrNull { it.wire == v }

    /** Applies one tool event to a plan (null: no plan yet). */
    fun apply(plan: List<Item>?, ev: Ev): List<Item>? {
        if (ev.kind != "tool" || ev.name !in TOOLS || ev.hidden) return plan
        val input = runCatching { json.parseToJsonElement(ev.args ?: "") as? JsonObject }.getOrNull() ?: return plan
        when (ev.name) {
            "TodoWrite" -> {
                val todos = input["todos"] as? JsonArray ?: return plan
                return todos.mapIndexed { i, t ->
                    val o = t as? JsonObject ?: JsonObject(emptyMap())
                    Item((i + 1).toString(), text(o, "content") ?: "", str(o, "activeForm"), status(str(o, "status")) ?: Status.PENDING)
                }
            }
            "TaskCreate" -> {
                // Claude Code numbers a session's steps 1, 2, 3, … ("Task #3 created"); without the result yet, the next one.
                val last = maxOf(0, (plan ?: emptyList()).maxOfOrNull { it.id.toIntOrNull() ?: 0 } ?: 0)
                val id = ev.result?.let { Regex("#(\\d+)").find(it)?.groupValues?.get(1) } ?: (last + 1).toString()
                // A new list: a new session starts again at #1, and a list that is all done makes room for the next one.
                val fresh = plan.isNullOrEmpty() || id == "1" || plan.all { it.status == Status.COMPLETED }
                val item = Item(id, (str(input, "subject") ?: str(input, "description") ?: "").trim(), str(input, "activeForm"), Status.PENDING)
                return (if (fresh) emptyList() else plan!!.filter { it.id != id }) + item
            }
            else -> {
                plan ?: return null
                val id = text(input, "taskId") ?: ""
                if (str(input, "status") == "deleted") return plan.filter { it.id != id }
                val st = status(str(input, "status"))
                val subject = str(input, "subject")?.trim()?.takeIf { it.isNotEmpty() }
                val form = str(input, "activeForm")
                return plan.map { p ->
                    if (p.id != id) p else p.copy(status = st ?: p.status, content = subject ?: p.content, activeForm = form ?: p.activeForm)
                }
            }
        }
    }

    /** The current step list of a chat (null: none). */
    fun of(events: List<Ev>): List<Item>? {
        var plan: List<Item>? = null
        for (e in events) plan = apply(plan, e)
        return plan?.takeIf { it.isNotEmpty() }
    }

    fun ofChat(events: List<ChatEvent>): List<Item>? =
        of(events.filter { it.kind == "tool" && it.name in TOOLS }.map { Ev(it.kind, it.name, it.args, it.result, it.hidden != null) })

    /** Steps show only when they help: two or more. */
    fun shows(plan: List<Item>?): Boolean = (plan?.size ?: 0) >= 2

    /** The step in progress (else the first open one) and the counts, for one line. */
    fun head(plan: List<Item>): Head {
        val done = plan.count { it.status == Status.COMPLETED }
        var index = plan.indexOfFirst { it.status == Status.IN_PROGRESS }
        if (index < 0) index = plan.indexOfFirst { it.status != Status.COMPLETED }
        return Head(done, plan.size, index)
    }
}
