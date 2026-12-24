package io.github.diogosns.kiki

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Monta um arquivo WAV (mono, 16 bits) com o som gravado. */
fun toWav(samples: ShortArray): ByteArray {
    val dataSize = samples.size * 2
    val wav = ByteBuffer.allocate(44 + dataSize).order(ByteOrder.LITTLE_ENDIAN)
    wav.put("RIFF".toByteArray()).putInt(36 + dataSize).put("WAVE".toByteArray())
    wav.put("fmt ".toByteArray()).putInt(16)
    wav.putShort(1).putShort(1) // PCM, um canal
    wav.putInt(SAMPLE_RATE).putInt(SAMPLE_RATE * 2)
    wav.putShort(2).putShort(16)
    wav.put("data".toByteArray()).putInt(dataSize)
    samples.forEach(wav::putShort)
    return wav.array()
}
