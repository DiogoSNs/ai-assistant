package io.github.diogosns.kiki

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Settings

/**
 * Volta a escutar "Kiki" depois que o celular reinicia ou o app é atualizado.
 *
 * O Android só libera o microfone a quem está na tela, então a Kiki aparece por um instante
 * e se recolhe sozinha. Se ela foi fechada pelo botão, continua fechada.
 */
class RestartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val expected = intent.action == Intent.ACTION_BOOT_COMPLETED ||
            intent.action == Intent.ACTION_MY_PACKAGE_REPLACED
        if (expected && !WakeWordService.isClosed(context) && Settings.canDrawOverlays(context)) {
            MainActivity.open(context)
        }
    }
}
