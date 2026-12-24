package io.github.diogosns.kiki

import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer

const val SAMPLE_RATE = 16_000

/** O áudio chega em trechos de 0,1 segundo. */
const val CHUNK = SAMPLE_RATE / 10

/** Recebe o áudio aos poucos e avisa quando ouviu o que esperava. */
interface WordDetector : AutoCloseable {
    fun hears(chunk: ShortArray, size: Int): Boolean
}

/**
 * Ouve alguém chamar "Kiki".
 *
 * O modelo de português não conhece esse nome e escreve "que que", ou só "que". Pedir a ele
 * para escolher numa lista curta de palavras fazia qualquer frase com "que" chamar a Kiki.
 * Aqui ele transcreve livremente, e só conta quando a frase *começa* pelo nome. Um "que"
 * único só vale se a voz tiver ali as duas sílabas de "Kiki".
 */
class CallDetector(model: Model) : WordDetector {

    /** O pedido dito junto com o nome ("Kiki, acende a luz"), em PCM; nulo se foi só o nome. */
    var command: ShortArray? = null
        private set

    private val recognizer = Recognizer(model, SAMPLE_RATE.toFloat()).apply { setWords(true) }
    private val gate = VoiceGate()
    private val recent = ArrayDeque<ShortArray>()
    private var speaking = false

    // A fala atual: o som, o volume dele a cada 10 ms e onde ela começa na contagem do reconhecedor
    private val speech = ArrayList<ShortArray>()
    private val levels = ArrayList<Double>()
    private val recentLevels = ArrayDeque<List<Double>>()
    private var samplesHeard = 0L
    private var speechStart = 0L

    override fun hears(chunk: ShortArray, size: Int): Boolean {
        val open = gate.isOpen(chunk, size)
        val audio = chunk.copyOf(size)
        if (open) {
            if (!speaking) {
                speaking = true
                startSpeech()
                // O comecinho da palavra veio antes de o volume subir
                recent.zip(recentLevels).forEach { (before, volume) -> listen(before, volume) }
                recent.clear()
                recentLevels.clear()
            }
            return listen(audio, gate.details) && isCall(recognizer.result)
        }
        recent.addLast(audio)
        recentLevels.addLast(gate.details)
        if (recent.size > RECENT_CHUNKS) {
            recent.removeFirst()
            recentLevels.removeFirst()
        }
        if (!speaking) return false
        speaking = false
        val called = isCall(recognizer.finalResult)
        recognizer.reset()
        return called
    }

    private fun startSpeech() {
        speech.clear()
        levels.clear()
        speechStart = samplesHeard
    }

    /** Devolve verdadeiro quando o reconhecedor percebeu o fim da frase. */
    private fun listen(audio: ShortArray, volume: List<Double>): Boolean {
        samplesHeard += audio.size
        if (speech.size < MAX_CHUNKS) {
            speech += audio
            levels += volume
        }
        return recognizer.acceptWaveForm(audio, audio.size)
    }

    private fun isCall(json: String): Boolean {
        val result = JSONObject(json)
        val text = result.optString("text")
        if (text.isEmpty()) return false
        val called = startsWithName(text, result.optJSONArray("result"))
        val tooLong = speech.size >= MAX_CHUNKS
        command = if (called && !JUST_NAME.matches(text) && !tooLong) {
            speech.flatMap(ShortArray::asIterable).toShortArray()
        } else {
            null
        }
        startSpeech()
        return called
    }

    private fun startsWithName(text: String, words: JSONArray?): Boolean {
        if (NAME.containsMatchIn(text)) return true

        val greeting = ONE_WORD.matchEntire(text)?.groupValues?.get(1)
        if (greeting != null) {
            // "o que" e "é que" são comuns na conversa: aí a frase precisa ter três sílabas
            val expected = if (greeting in SHORT_WORDS) 3 else 2
            val syllables = countSyllables(levels.takeLast(3 * LEVELS_PER_SECOND))
            return syllables.together >= 2 && syllables.total >= expected
        }

        // Frase maior: olha só o trecho do primeiro "que", que numa pergunta comum é bem curto
        val name = QUESTION_WORD.find(text) ?: return false
        val word = words?.optJSONObject(if (name.groupValues[1].isEmpty()) 0 else 1) ?: return false
        val offset = speechStart.toDouble() / SAMPLE_RATE
        val start = ((word.getDouble("start") - offset) * LEVELS_PER_SECOND).toInt()
        val end = ((word.getDouble("end") - offset) * LEVELS_PER_SECOND).toInt()
        return end - start >= NAME_LEVELS &&
            findSyllables(levels).count { it in start - 3..end + 3 } >= 2
    }

    override fun close() = recognizer.close()

    private companion object {
        const val RECENT_CHUNKS = 5
        const val MAX_CHUNKS = 120 // 12 segundos
        const val NAME_LEVELS = 30 // 0,3 segundo
        val SHORT_WORDS = setOf("e", "é", "ô", "o", "a")

        // "Que que foi?" e parecidas são perguntas do dia a dia, não um chamado
        val NAME = Regex(
            """^(?:(?:oi|olá|ei|e|é|ô|o|a|fala) )?(?:que que|qui que|quique|kiki)(?: (?!(?:foi|é|isso|aconteceu|tá|está)\b)|$)""",
        )
        val ONE_WORD = Regex("""(?:(oi|olá|ei|e|é|ô|o|a|fala) )?(?:que|qui|quem|quê)""")
        val JUST_NAME = Regex("""(?:\S+ )?(?:que|qui|quem|quê|que que|qui que|quique|kiki)""")
        val QUESTION_WORD = Regex("""^(oi |olá |ei |fala )?(?:que|qui) """)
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
