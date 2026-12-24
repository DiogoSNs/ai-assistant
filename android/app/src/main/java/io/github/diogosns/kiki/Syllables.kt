package io.github.diogosns.kiki

/** Sílabas de uma fala: `total` ao todo e `together` na maior sequência sem pausa. */
class Syllables(val total: Int, val together: Int)

/** Uma medida de volume a cada 10 ms. */
const val LEVELS_PER_SECOND = 100

/**
 * Conta as sílabas pelo volume da voz: cada vogal é um pico, e o "k" entre elas é um vale.
 *
 * O reconhecedor escreve "que" tanto para "ki" quanto para "Kiki"; o que separa os dois é
 * que "Kiki" tem dois picos.
 */
fun countSyllables(levels: List<Double>): Syllables {
    val peaks = findSyllables(levels)
    var together = if (peaks.isEmpty()) 0 else 1
    var run = 1
    for ((previous, next) in peaks.zipWithNext()) {
        run = if (next - previous in NEXT_SYLLABLE) run + 1 else 1
        together = maxOf(together, run)
    }
    return Syllables(peaks.size, together)
}

/** A posição do pico de cada sílaba, em medidas de 10 ms. */
fun findSyllables(levels: List<Double>): List<Int> {
    if (levels.isEmpty()) return emptyList()
    val background = levels.sorted()[levels.size / 5]
    val smooth = List(levels.size) { i ->
        val around = levels.subList(maxOf(i - 1, 0), minOf(i + 2, levels.size))
        maxOf(around.average() - background, 0.0)
    }
    val weakest = smooth.max() * WEAKEST_PEAK
    if (weakest == 0.0) return emptyList()

    val peaks = mutableListOf<Int>()
    var rising = true
    var top = 0.0
    var topAt = 0
    var valley = 0.0
    smooth.forEachIndexed { i, level ->
        if (rising) {
            if (level > top) {
                top = level
                topAt = i
            } else if (top >= weakest && level < top * VALLEY) {
                peaks += topAt
                rising = false
                valley = level
            }
        } else if (level < valley) {
            valley = level
        } else if (level >= weakest && level * VALLEY > valley) {
            rising = true
            top = level
            topAt = i
        }
    }
    if (rising && top >= weakest) peaks += topAt
    return peaks
}

/** Um pico precisa ter pelo menos esta parte do volume do pico mais alto. */
private const val WEAKEST_PEAK = 0.2

/** Entre duas sílabas o volume cai abaixo desta parte do pico. */
private const val VALLEY = 0.6

/** Distância entre sílabas da mesma palavra: de 0,08 a 0,45 segundo. */
private val NEXT_SYLLABLE = 8..45
