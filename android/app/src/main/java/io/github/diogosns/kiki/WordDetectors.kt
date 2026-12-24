package io.github.diogosns.kiki

import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer

const val SAMPLE_RATE = 16_000

/** O áudio chega em trechos de 0,1 segundo. */
const val CHUNK = SAMPLE_RATE / 10
private const val CHUNK_LEVELS = LEVELS_PER_SECOND / 10

/** Recebe o áudio aos poucos e avisa quando ouviu o que esperava. */
interface WordDetector : AutoCloseable {
    fun hears(chunk: ShortArray, size: Int): Boolean
}

/**
 * Ouve alguém chamar "Kiki".
 *
 * O modelo de português não conhece esse nome e escreve "que que", ou só "que". Pedir a ele
 * para escolher numa lista curta de palavras fazia qualquer frase com "que" chamar a Kiki.
 * Aqui ele transcreve livremente, e só conta quando a frase *começa* pelo nome. O "que"
 * sozinho só vale se for a frase inteira e se a voz tiver as duas sílabas de "Kiki".
 */
class CallDetector(model: Model) : WordDetector {

    private val recognizer = Recognizer(model, SAMPLE_RATE.toFloat())
    private val gate = VoiceGate()
    private val recent = ArrayDeque<ShortArray>()
    private var speaking = false

    /** Volume da fala atual, para contar as sílabas. */
    private val levels = ArrayDeque<Double>()

    override fun hears(chunk: ShortArray, size: Int): Boolean {
        val open = gate.isOpen(chunk, size)
        levels.addAll(gate.details)
        while (levels.size > MAX_LEVELS) levels.removeFirst()
        if (open) {
            if (!speaking) {
                speaking = true
                // O comecinho da palavra veio antes de o volume subir
                recent.forEach { recognizer.acceptWaveForm(it, it.size) }
                recent.clear()
            }
            return recognizer.acceptWaveForm(chunk, size) && isCall(recognizer.result)
        }
        recent.addLast(chunk.copyOf(size))
        if (recent.size > RECENT_CHUNKS) recent.removeFirst()
        if (!speaking) {
            while (levels.size > RECENT_LEVELS) levels.removeFirst()
            return false
        }
        speaking = false
        val called = isCall(recognizer.finalResult)
        recognizer.reset()
        return called
    }

    private fun isCall(result: String): Boolean {
        val text = JSONObject(result).optString("text")
        if (text.isEmpty()) return false
        val syllables = countSyllables(levels)
        levels.clear()
        if (NAME.containsMatchIn(text)) return true
        val greeting = ONE_WORD.matchEntire(text)?.groupValues?.get(1) ?: return false
        // "o que" e "é que" são comuns na conversa: aí a frase precisa ter três sílabas
        val expected = if (greeting in SHORT_WORDS) 3 else 2
        return syllables.together >= 2 && syllables.total >= expected
    }

    override fun close() = recognizer.close()

    private companion object {
        const val RECENT_CHUNKS = 5
        const val RECENT_LEVELS = RECENT_CHUNKS * CHUNK_LEVELS
        const val MAX_LEVELS = 3 * LEVELS_PER_SECOND
        val SHORT_WORDS = setOf("e", "é", "ô", "o", "a")
        val NAME = Regex("""^(?:(?:oi|olá|ei|e|é|ô|o|a|fala) )?(?:que que|qui que|quique|kiki)(?: |$)""")
        val ONE_WORD = Regex("""(?:(oi|olá|ei|e|é|ô|o|a|fala) )?(?:que|qui|quem|quê)""")
    }
}

/** Ouve pedidos para ela parar de falar, sem contar as palavras que ela mesma está dizendo. */
class StopDetector(model: Model, private val assistantText: () -> String) : WordDetector {

    private val recognizer = Recognizer(model, SAMPLE_RATE.toFloat(), JSONArray(WORDS).toString())

    override fun hears(chunk: ShortArray, size: Int): Boolean {
        val text = if (recognizer.acceptWaveForm(chunk, size)) {
            JSONObject(recognizer.result).optString("text")
        } else {
            JSONObject(recognizer.partialResult).optString("partial")
        }
        val word = STOP.find(text)?.groupValues?.get(1) ?: return false
        return !assistantText().contains(word, ignoreCase = true)
    }

    override fun close() = recognizer.close()

    private companion object {
        val WORDS = listOf(
            "pode parar", "para kiki", "kiki para", "silêncio", "chega",
            "tá bom", "já entendi", "entendi", "beleza", "[unk]",
        )
        val STOP = Regex("""(?:^| )(pode parar|para kiki|kiki para|silêncio|chega|tá bom|beleza|entendi)(?: |$)""")
    }
}
