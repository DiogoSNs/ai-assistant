package io.github.diogosns.kiki

import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Test

/** Sons sintéticos no lugar da voz: cada sílaba é um apito curto de 2 kHz. */
class SyllablesTest {

    private fun syllables(vararg startsMs: Int): Syllables {
        val audio = ShortArray(SAMPLE_RATE * 3 / 2) { i ->
            val ms = i * 1000 / SAMPLE_RATE
            val start = startsMs.lastOrNull { ms >= it && ms < it + 120 }
            val volume = if (start == null) 0.0 else 8000 * sin(PI * (ms - start) / 120)
            (volume * sin(2 * PI * 2000 * i / SAMPLE_RATE) + (i * 7919 % 41 - 20)).toInt().toShort()
        }
        val gate = VoiceGate()
        val levels = audio.toList().chunked(CHUNK).flatMap { chunk ->
            gate.isOpen(chunk.toShortArray(), chunk.size)
            gate.details
        }
        return countSyllables(levels)
    }

    @Test
    fun `ki sozinho tem uma silaba`() = assertEquals(1, syllables(500).together)

    @Test
    fun `Kiki tem duas silabas juntas`() = assertEquals(2, syllables(500, 700).together)

    @Test
    fun `ki repetido depois de uma pausa nao e Kiki`() {
        val result = syllables(200, 1000)
        assertEquals(1, result.together)
        assertEquals(2, result.total)
    }

    @Test
    fun `silencio nao tem silabas`() = assertEquals(0, countSyllables(List(100) { 0.0 }).total)
}
