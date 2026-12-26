package com.yudatoux.yan.mobile.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

const val SUGGESTION_KEY = "inkstone_prompt_suggestion"

/** 二选一：choices 是两个现成的回答，quote 是回复里问的那一句，target 是更可能选的那个 */
data class ReplyPair(val choices: List<String>, val quote: String, val target: Int?)

private val BAD_CHOICE = Regex("""^[!/]|[\r\n]""")
private val MARKED = Regex("""(\*\*|__|~~|`)(.+?)\1""")
private val HIDDEN = Regex("[\u200B\u2060\uFEFF]")
private val SPACES = Regex("""[\s\p{Z}]+""")
private val ENDING = Regex("[。.!！?？~～]+$")
private fun normalized(text: String) = text.replace(HIDDEN, "").replace(SPACES, " ").trim().replace(ENDING, "")

// 和电脑端 src/shared/prompt-suggestion.ts 同一套规则，改一边要改另一边
fun isPair(suggestion: String) = suggestion.startsWith("pair:")

/** 有一条不合规矩就整个不要：原文是给程序看的，绝不能露给用户 */
fun replyPair(suggestion: String?, reply: String?): ReplyPair? {
    if (suggestion == null || !isPair(suggestion) || reply.isNullOrEmpty() || suggestion.length > 1500) return null
    val json = runCatching { AppJson.parseToJsonElement(suggestion.substring(5)) }.getOrNull() as? JsonObject ?: return null
    fun text(value: Any?) = (value as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    val choices = (json["choices"] as? JsonArray)?.mapNotNull(::text)?.takeIf { it.size == 2 && (json["choices"] as JsonArray).size == 2 } ?: return null
    if (choices[0] == choices[1] || choices.any { it != it.trim() || it.length !in 1..120 || BAD_CHOICE.containsMatchIn(it) }) return null
    val quote = text(json["quote"])?.takeIf { it.length in 4..160 && it in reply } ?: return null
    val target = (json["target"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
    return ReplyPair(choices, quote, if (target == 0.0) 0 else if (target == 1.0) 1 else null)
}

/** 现在该不该给出建议。输入框里有没有字由输入框自己看 */
fun visibleSuggestion(suggestion: String?, lastUser: String?, enabled: Boolean, running: Boolean, answering: Boolean): String? {
    val text = suggestion?.trim().orEmpty()
    if (text.isEmpty() || text[0] == '!' || text[0] == '/' || !enabled || running || answering) return null
    if (!lastUser.isNullOrEmpty() && normalized(text) == normalized(lastUser)) return null
    return text
}

/** 引文在哪一段的哪几个字。blocks 是去掉标记后看得见的文字；出现两次分不清问的是哪句，跨段的也找不到，都不划 */
fun quoteSpot(blocks: List<String>, quote: String): Pair<Int, IntRange>? {
    val seen = if (blocks.any { quote in it }) quote else quote.replace(MARKED, "$2")
    if (seen.isEmpty()) return null
    val at = blocks.indices.filter { seen in blocks[it] }.singleOrNull() ?: return null
    val start = blocks[at].indexOf(seen)
    return if (start == blocks[at].lastIndexOf(seen)) at to (start until start + seen.length) else null
}
