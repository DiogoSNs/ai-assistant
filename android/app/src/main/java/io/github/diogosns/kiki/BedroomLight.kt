package io.github.diogosns.kiki

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Liga e desliga a luz do quarto por Bluetooth, sem o app da Tuya.
 *
 * A lâmpada não aceita conexão: ela escuta anúncios soltos no ar, como os de um
 * chaveiro localizador, e repete no ar cada comando que aceita. Repetimos o anúncio
 * captado do app da Tuya trocando duas coisas: o número do comando e a conta que
 * valida o pacote. Os dois anúncios captados ficam em `local.properties`, fora do Git.
 *
 * A lâmpada só aceita um número maior que o último, e o app da Tuya conta por fora.
 * Por isso subimos o número aos poucos até ouvir a lâmpada repetir o comando.
 */
@SuppressLint("MissingPermission") // conferida em hasPermission() por quem chama
class BedroomLight(private val context: Context) {

    private val onPacket = parse(BuildConfig.LIGHT_ON)
    private val offPacket = parse(BuildConfig.LIGHT_OFF)
    private val prefs = context.getSharedPreferences("light", Context.MODE_PRIVATE)
    private val worker = Executors.newSingleThreadExecutor() // um comando de cada vez, na ordem
    private val main = Handler(Looper.getMainLooper())

    private var advertising: AdvertiseCallback? = null
    private var scanner: BluetoothLeScanner? = null

    /** Comando que estamos esperando a lâmpada repetir. */
    private class Pending(val packet: ByteArray) {
        val heard = CountDownLatch(1)
    }

    @Volatile
    private var pending: Pending? = null

    val isConfigured get() = onPacket != null && offPacket != null

    fun hasPermission() = PERMISSIONS.all {
        context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
    }

    /** `onResult` recebe texto vazio se a lâmpada confirmou, ou o motivo da falha. */
    fun set(on: Boolean, onResult: (String) -> Unit) = worker.execute {
        val error = try {
            send(on)
        } catch (_: RuntimeException) { // o Bluetooth pode ser desligado no meio do envio
            "O Bluetooth do celular falhou."
        }
        main.post { onResult(error) }
    }

    private fun send(on: Boolean): String {
        val captured = (if (on) onPacket else offPacket) ?: return "A luz não foi configurada neste app."
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter
        val advertiser = adapter?.bluetoothLeAdvertiser
        val scanner = adapter?.bluetoothLeScanner
        if (advertiser == null || scanner == null) return "O Bluetooth do celular está desligado."

        listen(scanner, captured)
        val last = maxOf(prefs.getInt(KEY_NUMBER, 0), numberOf(captured))
        val climb = STEPS.map { last + it }
        // Se a última subida inteira falhou, a lâmpada pode ter parado no topo dela: passa um pouco
        val top = maxOf(climb.last(), prefs.getInt(KEY_FAILED_TOP, 0) + 1)
        for (number in (climb + top).distinct()) {
            val attempt = Pending(buildPacket(captured, number))
            pending = attempt
            if (!advertise(advertiser, attempt.packet)) return "O Bluetooth do celular recusou o envio."
            if (attempt.heard.await(ANSWER_MS, TimeUnit.MILLISECONDS)) {
                prefs.edit().putInt(KEY_NUMBER, number).remove(KEY_FAILED_TOP).apply()
                return ""
            }
        }
        // O número alto não vira o último: com a lâmpada desligada na parede, ele subiria à toa
        prefs.edit().putInt(KEY_FAILED_TOP, top).apply()
        advertising?.let(advertiser::stopAdvertising)
        return "A luz não respondeu. Ela pode estar desligada na parede ou longe do celular."
    }

    // ---------------------------------------------------------------------
    // Falar: o anúncio com o comando
    // ---------------------------------------------------------------------

    private fun advertise(advertiser: BluetoothLeAdvertiser, packet: ByteArray): Boolean {
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            // Só assim o Android põe os 3 bytes iniciais que a lâmpada exige
            .setConnectable(true)
            // Continua um pouco depois da primeira resposta, para a outra lâmpada também ouvir
            .setTimeout(SEND_MS)
            .build()

        val started = CountDownLatch(1)
        var accepted = false
        val callback = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
                accepted = true
                started.countDown()
            }

            override fun onStartFailure(errorCode: Int) = started.countDown()
        }
        advertising?.let(advertiser::stopAdvertising)
        advertising = callback
        advertiser.startAdvertising(settings, toAdvertiseData(packet), callback)
        return started.await(START_TIMEOUT_MS, TimeUnit.MILLISECONDS) && accepted
    }

    /** O Android só anuncia listas de códigos de 2 bytes; o pacote vai repartido em 13 deles. */
    private fun toAdvertiseData(packet: ByteArray): AdvertiseData {
        val data = AdvertiseData.Builder()
        for (i in packet.indices step 2) data.addServiceUuid(uuidAt(packet, i))
        return data.build()
    }

    // ---------------------------------------------------------------------
    // Ouvir: a lâmpada repete o comando que aceitou
    // ---------------------------------------------------------------------

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            val waiting = pending ?: return
            if (isEcho(result.scanRecord?.bytes ?: return, waiting.packet)) waiting.heard.countDown()
        }
    }

    private val stopScan = Runnable {
        try {
            scanner?.stopScan(scanCallback)
        } catch (_: IllegalStateException) {
            // Bluetooth desligado: a escuta já parou sozinha
        }
        scanner = null
    }

    /**
     * O Android bloqueia o app que começa a escutar mais de 5 vezes em 30 segundos,
     * então a escuta fica aberta por um minuto depois do último comando.
     */
    private fun listen(newScanner: BluetoothLeScanner, captured: ByteArray) = runOnMain {
        main.removeCallbacks(stopScan)
        main.postDelayed(stopScan, LISTEN_MS)
        if (scanner != null) return@runOnMain
        scanner = newScanner
        val filter = ScanFilter.Builder().setServiceUuid(uuidAt(captured, FIXED_CODE_INDEX)).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        newScanner.startScan(listOf(filter), settings, scanCallback)
    }

    private fun runOnMain(action: () -> Unit) {
        val done = CountDownLatch(1)
        main.post {
            try {
                action()
            } finally {
                done.countDown()
            }
        }
        done.await(START_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    }

    /** Fora da tela o Android silencia a escuta, e ela não volta sozinha: a próxima começa do zero. */
    fun stopListening() {
        main.removeCallbacks(stopScan)
        stopScan.run()
    }

    fun close() {
        stopListening()
        worker.shutdown()
    }

    companion object {
        /** O Android mostra as duas juntas, como "dispositivos por perto". */
        val PERMISSIONS = arrayOf(
            Manifest.permission.BLUETOOTH_ADVERTISE,
            Manifest.permission.BLUETOOTH_SCAN,
        )

        /** Quanto somar ao último número a cada tentativa sem resposta. */
        private val STEPS = listOf(1, 2, 4, 8, 16, 32, 64, 128, 256)

        private const val KEY_NUMBER = "last_number"
        private const val KEY_FAILED_TOP = "failed_top"
        private const val ANSWER_MS = 700L
        private const val SEND_MS = 1_500
        private const val START_TIMEOUT_MS = 1_500L
        private const val LISTEN_MS = 60_000L
        private const val PACKET_SIZE = 26
        private const val NUMBER_INDEX = 5
        private const val FIXED_CODE_INDEX = 2
        private const val UUID_16_BIT = "0000%04x-0000-1000-8000-00805f9b34fb"

        private fun parse(hex: String): ByteArray? =
            if (hex.length != PACKET_SIZE * 2) null
            else hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

        private fun ByteArray.unsigned(i: Int) = this[i].toInt() and 0xff

        private fun uuidAt(packet: ByteArray, i: Int) = ParcelUuid(
            UUID.fromString(UUID_16_BIT.format(packet.unsigned(i) or (packet.unsigned(i + 1) shl 8))),
        )

        private fun numberOf(packet: ByteArray) =
            (packet.unsigned(NUMBER_INDEX) shl 8) or packet.unsigned(NUMBER_INDEX + 1)

        private fun buildPacket(captured: ByteArray, number: Int) = captured.copyOf().also {
            it[NUMBER_INDEX] = (number shr 8).toByte()
            it[NUMBER_INDEX + 1] = number.toByte()
            it[PACKET_SIZE - 1] = checksum(it).toByte()
        }

        /** CRC-8 (polinômio 0x07, início 0x73) de tudo menos o primeiro e o último byte. */
        private fun checksum(packet: ByteArray): Int {
            var crc = 0x73
            for (i in 1 until PACKET_SIZE - 1) {
                crc = crc xor packet.unsigned(i)
                repeat(8) {
                    crc = (if (crc and 0x80 != 0) (crc shl 1) xor 0x07 else crc shl 1) and 0xff
                }
            }
            return crc
        }

        /** A lâmpada devolve o mesmo pacote com o primeiro byte (saltos restantes) menor. */
        private fun isEcho(record: ByteArray, sent: ByteArray): Boolean {
            for (start in 0..record.size - PACKET_SIZE) {
                if (record.unsigned(start) >= sent.unsigned(0)) continue
                if ((1 until PACKET_SIZE).all { record[start + it] == sent[it] }) return true
            }
            return false
        }
    }
}
