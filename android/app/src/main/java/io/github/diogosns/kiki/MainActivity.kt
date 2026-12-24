package io.github.diogosns.kiki

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import org.json.JSONObject

/**
 * A tela do app. Ela abre a mesma Kiki da nuvem usada no PC dentro de um WebView
 * (um navegador sem barra de endereço) e cuida do que só o Android resolve:
 * tela cheia, permissões, botão voltar, falta de internet, a luz do quarto e o "Kiki"
 * ouvido pelo [WakeWordService].
 */
class MainActivity : Activity() {

    private val kikiUri = Uri.parse(BuildConfig.KIKI_URL)

    private val light by lazy { BedroomLight(this) }

    private lateinit var root: FrameLayout
    private lateinit var webView: WebView
    private lateinit var offlineView: TextView

    /** Pedido de microfone da página, guardado enquanto o Android pergunta ao usuário. */
    private var pendingMicRequest: PermissionRequest? = null
    private var loadFailed = false
    private var visible = false
    private var screenTimeout = SYSTEM_TIMEOUT
    private var talking = false
    private var keepScreenOn = false

    /** A Kiki apareceu por cima do que você fazia no celular: ao terminar, ela se recolhe. */
    private var cameUninvited = false
    private val leave = Runnable {
        if (cameUninvited && !talking) moveTaskToBack(true)
        cameUninvited = false
    }

    /** O que espera a tela acender para ser feito. */
    private val whenVisible = mutableListOf<Runnable>()
    private val retry = Runnable { loadKiki() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = AudioManager.STREAM_MUSIC
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        webView = createWebView()
        offlineView = createOfflineView()
        root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(webView)
            addView(offlineView)
            // Em tela cheia o Android não encolhe a página sozinho quando o teclado abre
            setOnApplyWindowInsetsListener { view, insets ->
                view.setPadding(0, 0, 0, insets.getInsets(WindowInsets.Type.ime()).bottom)
                insets
            }
        }
        setContentView(root)
        @Suppress("DEPRECATION") // do Android 15 em diante já é o padrão; no 13 ainda precisa
        window.setDecorFitsSystemWindows(false)
        onBackInvokedDispatcher.registerOnBackInvokedCallback(
            OnBackInvokedDispatcher.PRIORITY_DEFAULT,
        ) { goBack() }
        WakeWordService.onInterrupt = {
            webView.evaluateJavascript("window.kikiInterruptWord?.()", null)
        }
        loadKiki()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        deliverWake()
    }

    // ---------------------------------------------------------------------
    // Ciclo de vida: o Android avisa quando o app aparece, some ou é fechado
    // ---------------------------------------------------------------------

    override fun onStart() {
        super.onStart()
        visible = true
        isOnScreen = true
        webView.onResume()
        if (loadFailed) loadKiki()
    }

    override fun onStop() {
        visible = false
        isOnScreen = false
        light.stopListening()
        webView.onPause()
        root.removeCallbacks(retry)
        setScreenTimeout(SYSTEM_TIMEOUT)
        CookieManager.getInstance().flush() // grava o acesso do PIN antes que o app possa ser fechado
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        if (wokeScreen) setScreenTimeout(WOKEN_SCREEN_MS)
        wokeScreen = false
        if (cameOverOtherApp) {
            cameUninvited = true
            leaveSoon()
        }
        cameOverOtherApp = false
        whenVisible.toList().also { whenVisible.clear() }.forEach(Runnable::run)
        setUpWakeWord()
    }

    /** Tocaram na tela: ela volta a apagar no tempo escolhido no celular. */
    override fun onUserInteraction() {
        super.onUserInteraction()
        cameUninvited = false
        setScreenTimeout(SYSTEM_TIMEOUT)
    }

    override fun onDestroy() {
        WakeWordService.onInterrupt = null
        WakeWordService.follow("standby")
        root.removeCallbacks(retry)
        root.removeCallbacks(leave)
        light.close()
        root.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    /** Voltar fecha o painel da Kiki; sem painel aberto, só minimiza o app. */
    private fun goBack() {
        webView.evaluateJavascript(CLOSE_DRAWER_JS) { closed ->
            if (closed != "true") moveTaskToBack(true)
        }
    }

    // ---------------------------------------------------------------------
    // Montagem da tela
    // ---------------------------------------------------------------------

    private fun createWebView() = WebView(this).apply {
        setBackgroundColor(Color.BLACK)
        isVerticalScrollBarEnabled = false
        isHorizontalScrollBarEnabled = false
        overScrollMode = View.OVER_SCROLL_NEVER
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // onde a Kiki guarda as preferências de aparência
            mediaPlaybackRequiresUserGesture = false // ela pode falar sem esperar um toque
            allowFileAccess = false
            allowContentAccess = false
            // A página reconhece o app por este nome e mostra o botão de falar
            userAgentString += " KikiAndroid/${BuildConfig.VERSION_NAME}"
        }
        webViewClient = KikiWebViewClient()
        webChromeClient = KikiWebChromeClient()
        // A página enxerga estas funções como `window.KikiAndroid`
        addJavascriptInterface(PageBridge(), "KikiAndroid")
    }

    private fun createOfflineView() = TextView(this).apply {
        setBackgroundColor(Color.BLACK)
        setTextColor(Color.WHITE)
        setText(R.string.offline)
        textSize = 18f
        gravity = Gravity.CENTER
        visibility = View.GONE
        setOnClickListener { loadKiki() }
    }

    private fun hideSystemBars() {
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsets.Type.systemBars())
        }
    }

    /**
     * Quando é a Kiki que acende a tela, ela não precisa ficar acesa os minutos escolhidos no
     * celular. O Android tem esse ajuste por janela, mas fora da lista oficial: se uma versão
     * futura o remover, só volta a valer o tempo do celular.
     */
    @SuppressLint("DiscouragedPrivateApi", "SoonBlockedPrivateApi")
    private fun setScreenTimeout(millis: Long) {
        if (millis == screenTimeout) return
        screenTimeout = millis
        try {
            val params = window.attributes
            WindowManager.LayoutParams::class.java.getField("userActivityTimeout").setLong(params, millis)
            window.attributes = params
        } catch (error: ReflectiveOperationException) {
            Log.w(TAG, "tempo de tela não ajustado", error)
        }
    }

    private fun loadKiki() {
        root.removeCallbacks(retry)
        loadFailed = false
        webView.loadUrl(BuildConfig.KIKI_URL)
    }

    private fun isKiki(uri: Uri) =
        uri.scheme == kikiUri.scheme && uri.host == kikiUri.host && uri.port == kikiUri.port

    // ---------------------------------------------------------------------
    // Navegação: só a Kiki abre dentro do app
    // ---------------------------------------------------------------------

    private inner class KikiWebViewClient : WebViewClient() {

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (isKiki(request.url)) return false
            if (request.isForMainFrame && request.url.scheme in listOf("http", "https")) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (_: ActivityNotFoundException) {
                    // Sem navegador instalado: não há o que abrir
                }
            }
            return true
        }

        override fun onReceivedError(
            view: WebView,
            request: WebResourceRequest,
            error: WebResourceError,
        ) {
            handleFailure(request)
        }

        /** O servidor respondeu com defeito, por exemplo no meio de uma publicação. */
        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            errorResponse: WebResourceResponse,
        ) {
            if (errorResponse.statusCode >= 500) handleFailure(request)
        }

        private fun handleFailure(request: WebResourceRequest) {
            // Sem os scripts a página abre pela metade, com o rosto parado: conta como falha também
            val isKikiScript = isKiki(request.url) && request.url.path.orEmpty().endsWith(".js")
            if (!request.isForMainFrame && !isKikiScript) return
            loadFailed = true
            offlineView.visibility = View.VISIBLE
            root.removeCallbacks(retry)
            root.postDelayed(retry, RETRY_MS)
        }

        override fun onPageFinished(view: WebView, url: String) {
            // Também é chamado depois de um erro
            if (loadFailed) return
            offlineView.visibility = View.GONE
            deliverWake()
        }

        /** O Android pode encerrar o navegador interno para liberar memória; a tela é refeita. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }
    }

    // ---------------------------------------------------------------------
    // Microfone: a página pede ao app, e o app pede ao usuário
    // ---------------------------------------------------------------------

    private inner class KikiWebChromeClient : WebChromeClient() {

        override fun onPermissionRequest(request: PermissionRequest) {
            val wantsMic = PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources
            when {
                !isKiki(request.origin) || !wantsMic -> request.deny()
                hasMicPermission() -> request.grantMic()
                else -> {
                    pendingMicRequest?.deny()
                    pendingMicRequest = request
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQUEST_CODE)
                }
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (pendingMicRequest == request) pendingMicRequest = null
        }
    }

    // ---------------------------------------------------------------------
    // "Kiki": o serviço ouve, abre esta tela, e a página começa a escutar
    // ---------------------------------------------------------------------

    /**
     * O chamado fica no serviço, e não no pedido de abertura: assim outro app não consegue
     * fingir que chamaram a Kiki. Se a página ainda está abrindo, `onPageFinished` tenta de novo.
     */
    private fun deliverWake() {
        if (!WakeWordService.hasCall) return
        webView.evaluateJavascript(WAKE_JS) { answered ->
            if (answered == "true") WakeWordService.answerCall()
        }
    }

    /**
     * Pede uma liberação por vez, sempre que a tela volta, e liga a escuta.
     * O que for recusado não é pedido de novo.
     */
    @SuppressLint("BatteryLife") // sem isso o Android fecha a escuta com a tela apagada
    private fun setUpWakeWord() {
        val permissions = arrayOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.POST_NOTIFICATIONS,
        ).filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (permissions.isNotEmpty() && askOnce("permissions")) {
            requestPermissions(permissions.toTypedArray(), WAKE_REQUEST_CODE)
            return
        }
        if (!hasMicPermission()) return
        WakeWordService.start(this)

        val page = Uri.parse("package:$packageName")
        if (!Settings.canDrawOverlays(this)) {
            if (!askOnce("overlay")) return
            AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle(R.string.overlay_title)
                .setMessage(R.string.overlay_text)
                .setPositiveButton(R.string.overlay_ok) { _, _ ->
                    startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, page))
                }
                .setNegativeButton(R.string.overlay_later, null)
                .show()
            return
        }
        val power = getSystemService(PowerManager::class.java)
        if (!power.isIgnoringBatteryOptimizations(packageName) && askOnce("battery")) {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, page))
        }
    }

    private fun askOnce(what: String): Boolean {
        val asked = getSharedPreferences("asked", Context.MODE_PRIVATE)
        if (asked.getBoolean(what, false)) return false
        asked.edit().putBoolean(what, true).apply()
        return true
    }

    // ---------------------------------------------------------------------
    // Luz do quarto: a nuvem pede à página, e a página pede ao app
    // ---------------------------------------------------------------------

    private fun updateKeepScreenOn() {
        val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (talking || keepScreenOn) window.addFlags(flag) else window.clearFlags(flag)
    }

    /** Conta de novo o tempo para se recolher; durante a conversa não conta. */
    private fun leaveSoon() {
        root.removeCallbacks(leave)
        if (cameUninvited && !talking) root.postDelayed(leave, LEAVE_MS)
    }

    private inner class PageBridge {

        @JavascriptInterface
        fun canControlLight() = light.isConfigured

        /** Estado da conversa: decide quem usa o microfone e se a tela pode apagar. */
        @JavascriptInterface
        fun setWakeMode(state: String) = runOnUiThread {
            WakeWordService.follow(state)
            talking = state == "listening" || state == "thinking" || state == "speaking"
            updateKeepScreenOn()
            leaveSoon()
        }

        /** Opção "Tela sempre ligada" do painel. */
        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) = runOnUiThread {
            keepScreenOn = on
            updateKeepScreenOn()
        }

        /** Um lembrete tocou: aparece mesmo com a tela apagada. */
        @JavascriptInterface
        fun showScreen() = runOnUiThread {
            if (!visible && Settings.canDrawOverlays(this@MainActivity)) open(this@MainActivity)
        }

        /** "Kiki, acende a luz" dito de uma vez: o pedido já gravado, em WAV base64, ou vazio. */
        @JavascriptInterface
        fun takeCommand(): String =
            WakeWordService.takeCommand()?.let { Base64.encodeToString(it, Base64.NO_WRAP) }.orEmpty()

        /** A fala dela, para as próprias palavras não a interromperem. */
        @JavascriptInterface
        fun setLastAssistantText(text: String) = WakeWordService.setAssistantText(text)

        /** Botão "Fechar a Kiki" do painel: encerra tudo, inclusive a escuta. */
        @JavascriptInterface
        fun quit() = runOnUiThread {
            WakeWordService.stop(this@MainActivity)
            finishAndRemoveTask()
        }

        /** O WebView chama fora da thread principal; a resposta volta por `kikiLightResult`. */
        @JavascriptInterface
        fun setLight(requestId: String, on: Boolean) = runOnUiThread {
            if (visible) controlLight(requestId, on) else controlLightOnScreen(requestId, on)
        }
    }

    private fun controlLight(requestId: String, on: Boolean) {
        if (light.hasPermission()) {
            root.removeCallbacks(leave) // recolhida, ela não ouviria a lâmpada confirmar
            light.set(on) { error -> sendLightResult(requestId, error) }
        } else {
            requestPermissions(BedroomLight.PERMISSIONS, LIGHT_REQUEST_CODE)
            sendLightResult(requestId, getString(R.string.light_permission))
        }
    }

    /**
     * Fora da tela o Android deixa enviar, mas não deixa ouvir a lâmpada confirmar. Então a
     * tela acende para cumprir o pedido (feito no PC, por exemplo) e depois apaga sozinha.
     */
    private fun controlLightOnScreen(requestId: String, on: Boolean) {
        val pending = Runnable { controlLight(requestId, on) }
        whenVisible += pending
        if (Settings.canDrawOverlays(this)) {
            open(this)
        }
        root.postDelayed({
            if (whenVisible.remove(pending)) sendLightResult(requestId, getString(R.string.light_background))
        }, SCREEN_ON_MS)
    }

    /** `error` vazio significa que a lâmpada confirmou. */
    private fun sendLightResult(requestId: String, error: String) {
        if (isDestroyed) return
        leaveSoon()
        val args = "${JSONObject.quote(requestId)}, ${JSONObject.quote(error)}"
        webView.evaluateJavascript("window.kikiLightResult?.($args)", null)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != MIC_REQUEST_CODE) return
        val request = pendingMicRequest
        pendingMicRequest = null
        if (hasMicPermission()) {
            request?.grantMic()
        } else {
            request?.deny()
            Toast.makeText(this, R.string.mic_denied, Toast.LENGTH_LONG).show()
        }
    }

    private fun hasMicPermission() =
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun PermissionRequest.grantMic() =
        grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))

    companion object {
        /** A última abertura encontrou a tela apagada. */
        private var wokeScreen = false

        /** A última abertura foi por cima de outro app, com a tela acesa. */
        private var cameOverOtherApp = false
        private var isOnScreen = false

        /** Abre a Kiki por cima de tudo, acendendo a tela se preciso. */
        fun open(context: Context) {
            wokeScreen = !context.getSystemService(PowerManager::class.java).isInteractive
            cameOverOtherApp = !wokeScreen && !isOnScreen
            context.startActivity(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        }

        private const val TAG = "Kiki"
        private const val SYSTEM_TIMEOUT = -1L
        private const val WOKEN_SCREEN_MS = 20_000L
        private const val LEAVE_MS = 8_000L

        private const val MIC_REQUEST_CODE = 1
        private const val LIGHT_REQUEST_CODE = 2
        private const val WAKE_REQUEST_CODE = 3
        private const val RETRY_MS = 5_000L
        private const val SCREEN_ON_MS = 3_000L

        private const val WAKE_JS = "Boolean(window.kikiWakeWord?.())"

        private const val CLOSE_DRAWER_JS = """
            (() => {
              if (!document.getElementById("drawer")?.classList.contains("open")) return false;
              document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
              return true;
            })()
        """
    }
}
