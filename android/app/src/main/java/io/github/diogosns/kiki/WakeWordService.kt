package io.github.diogosns.kiki

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock
import org.vosk.Model
import org.vosk.android.StorageService

/**
 * Escuta "Kiki" o tempo todo, mesmo com a tela apagada, e abre o app quando ouve.
 *
 * É um "serviço em primeiro plano": o Android só deixa um app usar o microfone fora da
 * tela se ele mostrar uma notificação fixa. O reconhecimento (Vosk) roda no próprio
 * celular, sem internet, com o mesmo modelo de voz do app do PC.
 *
 * O microfone tem um dono por vez: enquanto você fala com a Kiki quem grava é a página,
 * e este serviço solta o microfone até ela avisar que a conversa acabou.
 */
class WakeWordService : Service() {

    private enum class Listening(val source: Int) {
        /** Esperando ser chamada. */
        WAKE(MediaRecorder.AudioSource.VOICE_RECOGNITION),

        /** Falando: só presta atenção em pedidos para parar, descontando a própria voz. */
        INTERRUPT(MediaRecorder.AudioSource.VOICE_COMMUNICATION),
    }

    private val main = Handler(Looper.getMainLooper())
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()

    // Protegidos por `lock`
    private var wanted: Listening? = Listening.WAKE
    private var running = true

    @Volatile
    private var assistantText = ""

    /** Se a página não responder ao chamado (sem internet, por exemplo), volta a escutar. */
    private val resume = Runnable { listenFor(Listening.WAKE) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stop(this)
            stopSelf()
            return START_NOT_STICKY
        }
        if (instance == null) {
            startForeground(
                NOTIFICATION_ID,
                createNotification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
            instance = this
            thread(name = "kiki-wake-word") { listenLoop() }
        }
        // Não volta sozinho: o Android não libera o microfone a um serviço que ele mesmo religou
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        main.removeCallbacks(resume)
        lock.withLock {
            running = false
            changed.signalAll()
        }
        super.onDestroy()
    }

    /** Estado da conversa, informado pela página. */
    private fun follow(state: String) {
        main.removeCallbacks(resume)
        listenFor(
            when (state) {
                "standby", "sleeping" -> Listening.WAKE
                "speaking" -> Listening.INTERRUPT
                else -> null
            },
        )
    }

    private fun listenFor(next: Listening?) = lock.withLock {
        wanted = next
        changed.signalAll()
    }

    private fun isWanted(listening: Listening) = lock.withLock { running && wanted == listening }

    // ---------------------------------------------------------------------
    // Escuta (thread própria)
    // ---------------------------------------------------------------------

    private fun listenLoop() {
        val model = try {
            Model(StorageService.sync(this, MODEL_ASSET, MODEL_ASSET))
        } catch (error: java.io.IOException) {
            Log.e(TAG, "modelo de voz não abriu", error)
            main.post(::stopSelf)
            return
        }
        model.use {
            while (true) {
                val listening = lock.withLock {
                    while (running && wanted == null) changed.await()
                    if (!running) return
                    wanted!!
                }
                // Tempo para a página soltar o microfone
                Thread.sleep(MIC_HANDOVER_MS)
                if (isWanted(listening) && !listen(model, listening)) Thread.sleep(MIC_RETRY_MS)
            }
        }
    }

    /** Escuta até ouvir a palavra ou mudar o estado. Devolve falso se o microfone falhou. */
    @SuppressLint("MissingPermission") // o serviço só começa com a permissão do microfone
    private fun listen(model: Model, listening: Listening): Boolean {
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
        )
        val mic = AudioRecord(
            listening.source, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuffer, SAMPLE_RATE * 2), // 1 segundo de folga
        )
        try {
            if (mic.state != AudioRecord.STATE_INITIALIZED) return false
            mic.startRecording()
            // Um detector novo por escuta: o antigo repetiria a última palavra ouvida
            val detector = when (listening) {
                Listening.WAKE -> CallDetector(model)
                Listening.INTERRUPT -> StopDetector(model) { assistantText }
            }
            detector.use {
                val chunk = ShortArray(CHUNK)
                while (isWanted(listening)) {
                    val read = mic.read(chunk, 0, CHUNK)
                    if (read <= 0) return false
                    if (!detector.hears(chunk, read)) continue
                    lock.withLock { if (wanted == listening) wanted = null }
                    command = (detector as? CallDetector)?.command?.let(::toWav)
                    main.post { heard(listening) }
                    return true
                }
            }
            return true
        } catch (error: IllegalStateException) {
            Log.w(TAG, "microfone ocupado", error)
            return false
        } finally {
            mic.release()
        }
    }

    private fun heard(listening: Listening) {
        if (instance !== this) return
        main.postDelayed(resume, NO_ANSWER_MS)
        if (listening == Listening.INTERRUPT) {
            onInterrupt?.invoke()
            return
        }
        Log.i(TAG, "chamaram a Kiki")
        calledAt = SystemClock.elapsedRealtime()
        MainActivity.open(this)
    }

    // ---------------------------------------------------------------------
    // Notificação fixa
    // ---------------------------------------------------------------------

    private fun createNotification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.wake_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 0, Intent(this, WakeWordService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_listening)
            .setContentTitle(getString(R.string.wake_title))
            .setContentText(getString(R.string.wake_text))
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, getString(R.string.wake_stop), stop).build())
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val TAG = "KikiWakeWord"
        private const val ACTION_STOP = "io.github.diogosns.kiki.STOP_LISTENING"
        private const val CHANNEL_ID = "wake-word"
        private const val NOTIFICATION_ID = 1
        private const val MODEL_ASSET = "vosk-model"
        private const val MIC_HANDOVER_MS = 220L
        private const val MIC_RETRY_MS = 2_000L
        private const val NO_ANSWER_MS = 15_000L
        private const val CALL_VALID_MS = 20_000L

        @Volatile
        private var instance: WakeWordService? = null

        val isRunning get() = instance != null

        @Volatile
        private var calledAt: Long? = null

        /** Chamaram a Kiki agora há pouco e a página ainda não atendeu. */
        val hasCall get() = calledAt?.let { SystemClock.elapsedRealtime() - it < CALL_VALID_MS } ?: false

        /** O pedido dito junto com o chamado, em WAV. */
        @Volatile
        private var command: ByteArray? = null

        /** Entrega o pedido uma vez só. */
        @Synchronized
        fun takeCommand(): ByteArray? = command.also { command = null }.takeIf { hasCall }

        fun answerCall() {
            calledAt = null
        }

        /** Chamado na thread principal quando pedem para ela parar de falar. */
        var onInterrupt: (() -> Unit)? = null

        /** Só pode começar com o app na tela: é assim que o Android libera o microfone. */
        fun start(context: Context) {
            val allowed = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
            if (allowed && !isRunning) {
                setClosed(context, false)
                context.startForegroundService(Intent(context, WakeWordService::class.java))
            }
        }

        /** Para de escutar de vez; só volta quando o app for aberto. */
        fun stop(context: Context) {
            setClosed(context, true)
            instance?.stopSelf()
        }

        /** Fechada de propósito: não volta sozinha quando o celular reinicia. */
        fun isClosed(context: Context) = state(context).getBoolean("closed", false)

        private fun setClosed(context: Context, closed: Boolean) =
            state(context).edit().putBoolean("closed", closed).apply()

        private fun state(context: Context) = context.getSharedPreferences("wake", Context.MODE_PRIVATE)

        fun follow(state: String) {
            instance?.follow(state)
        }

        fun setAssistantText(text: String) {
            instance?.assistantText = text
        }
    }
}
