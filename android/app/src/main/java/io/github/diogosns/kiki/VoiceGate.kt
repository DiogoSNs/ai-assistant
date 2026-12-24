package io.github.diogosns.kiki

import kotlin.math.max
import kotlin.math.sqrt

/**
 * Diz se há voz no trecho de áudio, comparando com o barulho de fundo dos últimos segundos.
 *
 * Reconhecer fala gasta bastante bateria; com isso o reconhecedor só trabalha quando
 * alguém fala. Só mede acima de 1000 Hz, onde a voz se destaca de ventilador e trânsito.
 */
class VoiceGate {

    private val levels = ArrayDeque<Double>()
    private var openChunks = 0

    /** Volume do último trecho, a cada 10 ms. */
    var details = emptyList<Double>()
        private set

    // Memória do filtro que corta os graves
    private var x1 = 0.0
    private var x2 = 0.0
    private var y1 = 0.0
    private var y2 = 0.0

    /** Fica aberto por mais um instante depois da voz, para não cortar o fim da palavra. */
    fun isOpen(chunk: ShortArray, size: Int): Boolean {
        val level = levelAbove1kHz(chunk, size)
        if (level > SILENT_MIC) {
            levels.addLast(level)
            if (levels.size > BACKGROUND_CHUNKS) levels.removeFirst()
        }
        // Os trechos mais baixos são o fundo: quem fala sempre faz pausas
        val background = if (levels.size < 5) level else levels.sorted()[levels.size / 5]
        if (level > max(background * LOUDER_THAN_BACKGROUND, MIN_LEVEL)) openChunks = HOLD_CHUNKS
        else if (openChunks > 0) openChunks--
        return openChunks > 0
    }

    private fun levelAbove1kHz(chunk: ShortArray, size: Int): Double {
        val step = SAMPLE_RATE / LEVELS_PER_SECOND
        val steps = DoubleArray(size / step + 1)
        var sum = 0.0
        for (i in 0 until size) {
            val x = chunk[i].toDouble()
            // Butterworth passa-alta de 2ª ordem, corte em 1 kHz para áudio de 16 kHz
            val y = 0.75707638 * (x - 2 * x1 + x2) + 1.45424359 * y1 - 0.57406192 * y2
            x2 = x1
            x1 = x
            y2 = y1
            y1 = y
            sum += y * y
            steps[i / step] += y * y
        }
        details = List(size / step) { sqrt(steps[it] / step) }
        return sqrt(sum / size)
    }

    private companion object {
        // Em trechos de 0,1 segundo
        const val BACKGROUND_CHUNKS = 50
        const val HOLD_CHUNKS = 6

        const val LOUDER_THAN_BACKGROUND = 2.0
        const val MIN_LEVEL = 20.0
        const val SILENT_MIC = 1.0
    }
}
