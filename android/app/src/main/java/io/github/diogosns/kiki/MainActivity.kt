package io.github.diogosns.kiki

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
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
 * tela cheia, permissão do microfone, botão voltar, falta de internet e a luz do quarto.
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
        loadKiki()
    }

    // ---------------------------------------------------------------------
    // Ciclo de vida: o Android avisa quando o app aparece, some ou é fechado
    // ---------------------------------------------------------------------

    override fun onStart() {
        super.onStart()
        visible = true
        webView.onResume()
        if (loadFailed) loadKiki()
    }

    override fun onStop() {
        visible = false
        light.stopListening()
        webView.onPause()
        root.removeCallbacks(retry)
        CookieManager.getInstance().flush() // grava o acesso do PIN antes que o app possa ser fechado
        super.onStop()
    }

    override fun onDestroy() {
        root.removeCallbacks(retry)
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
        if (light.isConfigured) addJavascriptInterface(PageBridge(), "KikiAndroid")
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
            if (!loadFailed) offlineView.visibility = View.GONE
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
    // Luz do quarto: a nuvem pede à página, e a página pede ao app
    // ---------------------------------------------------------------------

    private inner class PageBridge {

        /** O WebView chama fora da thread principal; a resposta volta por `kikiLightResult`. */
        @JavascriptInterface
        fun setLight(requestId: String, on: Boolean) = runOnUiThread {
            when {
                // Fora da tela o Android deixa enviar, mas não deixa ouvir a lâmpada confirmar
                !visible -> sendLightResult(requestId, getString(R.string.light_background))
                light.hasPermission() -> light.set(on) { error -> sendLightResult(requestId, error) }
                else -> {
                    requestPermissions(BedroomLight.PERMISSIONS, LIGHT_REQUEST_CODE)
                    sendLightResult(requestId, getString(R.string.light_permission))
                }
            }
        }
    }

    /** `error` vazio significa que a lâmpada confirmou. */
    private fun sendLightResult(requestId: String, error: String) {
        if (isDestroyed) return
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

    private companion object {
        const val MIC_REQUEST_CODE = 1
        const val LIGHT_REQUEST_CODE = 2
        const val RETRY_MS = 5_000L

        const val CLOSE_DRAWER_JS = """
            (() => {
              if (!document.getElementById("drawer")?.classList.contains("open")) return false;
              document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
              return true;
            })()
        """
    }
}
