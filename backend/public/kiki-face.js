/**
 * KikiFaceEngine — Motor Vetorial 60 FPS (ADR #006)
 *
 * Inspirado diretamente nos GIFs do Dasai Mochi (proporção chibi com boca aconchegada
 * entre os olhos, olhos squircle em #e6e6e6 com brilho de borda #ffffff, lágrimas em
 * cascata, > < sorrindo, corações brilhantes, blush fofo, espirais grossas) + física
 * elástica de molas + perspectiva 3D esférica + onda sonora estilo Arctic Monkeys AM.
 */
(function (global) {
  "use strict";

  /** Paleta unificada 1:1 com os GIFs do Mochi. */
  const OLED_FILL = "#e6e6e6";
  const OLED_RIM = "#ffffff";
  const OLED_MID = "#b8b8b8";

  /** WebViews antigos (Chrome < 99) não têm roundRect. Aceita raio único ou [tl, tr, br, bl]. */
  if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, radii = 0) {
      const max = Math.min(Math.abs(w), Math.abs(h)) / 2;
      const [tl, tr, br, bl] = (Array.isArray(radii) ? radii : [radii, radii, radii, radii]).map(
        (r) => Math.max(0, Math.min(r, max)),
      );
      this.moveTo(x + tl, y);
      this.arcTo(x + w, y, x + w, y + h, tr);
      this.arcTo(x + w, y + h, x, y + h, br);
      this.arcTo(x, y + h, x, y, bl);
      this.arcTo(x, y, x + w, y, tl);
      this.closePath();
    };
  }

  const FRAME_60_MS = 1000 / 60;
  /** Dormindo quase nada se move: 20 quadros/s poupam bateria sem diferença visível. */
  const SLEEP_FRAME_MS = 50;
  /** Expressões de olho desenhado à mão, em que uma piscada causaria falha visual. */
  const NO_BLINK_EXPRESSIONS = new Set([
    "sleeping", "happy", "laughing", "kissy", "dizzy", "yawn", "winking", "crying", "embarrassed", "confused", "surprised", "eyeroll",
  ]);

  class Spring {
    constructor(value, stiffness = 0.15, damping = 0.72) {
      this.value = value;
      this.target = value;
      this.vel = 0;
      this.stiffness = stiffness;
      this.damping = damping;
    }
    /** `k` = duração do quadro em unidades de 1/60 s (mesma velocidade em 30, 60 ou 144 Hz). */
    step(k) {
      const force = (this.target - this.value) * this.stiffness;
      this.vel = (this.vel + force * k) * Math.pow(this.damping, k);
      this.value += this.vel * k;
      return this.value;
    }
    impulse(v) {
      this.vel += v;
    }
    /** Vai direto ao valor, sem animar. */
    stopAt(value) {
      this.value = value;
      this.target = value;
      this.vel = 0;
    }
  }

  /** Lista completa de expressões suportadas pelo motor vetorial. */
  const KIKI_EXPRESSIONS = [
    "neutral",
    "happy",
    "laughing",
    "loving",
    "kissy",
    "cool",
    "curious",
    "focused",
    "surprised",
    "shocked",
    "confused",
    "embarrassed",
    "silly",
    "winking",
    "sad",
    "crying",
    "angry",
    "furious",
    "tired",
    "yawn",
    "sleeping",
    "dizzy",
    "eyeroll",
    "dancing",
  ];

  class KikiFaceEngine {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");

      // Estado lógico
      this.assistantState = "sleeping";
      this.mood = "sleeping";
      this.activity = null;
      this.overrideMood = null;
      this.overrideUntil = 0;
      this.musicPlaying = false;
      this.followUpRemainingMs = 0;
      this.voiceLevel = 0;
      this.pointerActive = false;
      this.pointerX = 0;
      this.pointerY = 0;

      // Idle timers
      const now = performance.now();
      this.nextBlinkAt = now + 2200;
      this.nextSaccadeAt = now + 1500;
      this.idleGazeX = 0;
      this.idleGazeY = 0;
      this.yawnStartedAt = 0;
      this.eyerollStartedAt = 0;
      this._lastExpr = null;

      // Molas independentes para fluidez elástica contínua
      this.s = {
        gazeX: new Spring(0, 0.11, 0.72),
        gazeY: new Spring(0, 0.11, 0.72),
        headTilt: new Spring(0, 0.12, 0.74),
        leftW: new Spring(1, 0.16, 0.70),
        leftH: new Spring(1, 0.16, 0.70),
        rightW: new Spring(1, 0.16, 0.70),
        rightH: new Spring(1, 0.16, 0.70),
        topLidL: new Spring(0, 0.15, 0.74),
        topLidR: new Spring(0, 0.15, 0.74),
        topTiltL: new Spring(0, 0.15, 0.74),
        topTiltR: new Spring(0, 0.15, 0.74),
        browAlpha: new Spring(0, 0.14, 0.78),
        browLiftL: new Spring(0, 0.14, 0.74),
        browLiftR: new Spring(0, 0.14, 0.74),
        browAngleL: new Spring(0, 0.14, 0.74),
        browAngleR: new Spring(0, 0.14, 0.74),
        mouthAlpha: new Spring(0, 0.18, 0.78),
        // Amortecimento crítico na abertura da boca -> zero tremor!
        mouthOpen: new Spring(0, 0.30, 0.38),
        mouthCurve: new Spring(0, 0.16, 0.76),
        mouthWidth: new Spring(1, 0.16, 0.78),
        bounceY: new Spring(0, 0.18, 0.66),
        blink: new Spring(0, 0.38, 0.60),
      };

      this._rafId = null;
      this._lastFrameAt = 0;
      this._paused = false;
      // Redimensionar limpa o canvas, então só marcamos aqui e aplicamos dentro do próximo quadro
      this._needsResize = true;
      const markResize = () => { this._needsResize = true; };
      window.addEventListener("resize", markResize);
      if ("ResizeObserver" in window) new ResizeObserver(markResize).observe(canvas);
      this.resize();
      this._applyTargets("sleeping");
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = this.canvas.getBoundingClientRect();
      this._needsResize = false;
      this.width = rect.width;
      this.height = rect.height;
      this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
      this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    start() {
      if (this._rafId) return;
      this._lastFrameAt = 0;
      const loop = (now) => {
        // Agenda antes de desenhar: um erro em um quadro não congela o rosto para sempre
        this._rafId = requestAnimationFrame(loop);
        if (this._paused) return;
        const firstFrame = this._lastFrameAt === 0; // ao abrir ou voltar da pausa, desenha sempre
        const elapsed = firstFrame ? FRAME_60_MS : now - this._lastFrameAt;
        const saving = this.assistantState === "sleeping" && !this.overrideMood;
        if (saving && !firstFrame && elapsed < SLEEP_FRAME_MS - 4) return;
        this._lastFrameAt = now;
        try {
          if (this._needsResize) this.resize();
          this._render(now, Math.min(3, elapsed / FRAME_60_MS));
        } catch (err) {
          this._needsResize = true; // restaura o estado do canvas no próximo quadro
          if (!this._renderErrorLogged) {
            this._renderErrorLogged = true;
            console.error("[kiki-face] falha ao desenhar", err);
          }
        }
      };
      this._rafId = requestAnimationFrame(loop);
    }

    stop() {
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    }

    /** Para de desenhar enquanto o rosto está coberto (tela apagada). */
    setPaused(paused) {
      this._paused = Boolean(paused);
      this._lastFrameAt = 0;
    }

    setState(state, mood, activity = null) {
      const prevState = this.assistantState;
      this.assistantState = state;
      this.activity = activity || null;

      if (state === "sleeping") {
        this.mood = "sleeping";
        this.overrideMood = null;
      } else if (state === "standby" && prevState === "sleeping") {
        this.mood = "neutral";
        this.triggerWakeUpSequence();
      } else if (mood) {
        this.mood = mood;
      } else if (state === "standby") {
        this.mood = "neutral";
      }
    }

    setTemporaryExpression(expr, durationMs = 2600) {
      this.overrideMood = expr;
      this.overrideUntil = performance.now() + durationMs;
      if (expr === "yawn") {
        this.yawnStartedAt = performance.now();
      }
      if (expr === "happy" || expr === "surprised" || expr === "laughing") {
        this.s.bounceY.impulse(-6);
      }
    }

    clearTemporaryExpression() {
      this.overrideMood = null;
      this.overrideUntil = 0;
    }

    triggerWakeUpSequence() {
      this.setTemporaryExpression("tired", 420);
      setTimeout(() => {
        this.triggerDoubleBlink();
      }, 430);
      setTimeout(() => {
        if (this.assistantState === "standby") {
          this.setTemporaryExpression("happy", 1200);
        }
      }, 650);
    }

    triggerTimerAlertSequence() {
      this.setTemporaryExpression("surprised", 900);
      this.s.bounceY.impulse(-9);
      setTimeout(() => {
        this.setTemporaryExpression("laughing", 2200);
        this.s.bounceY.impulse(-7);
      }, 900);
    }

    triggerBlink() {
      this.s.blink.target = 1;
      setTimeout(() => {
        this.s.blink.target = 0;
      }, 105);
    }

    triggerDoubleBlink() {
      this.triggerBlink();
      setTimeout(() => this.triggerBlink(), 220);
    }

    setPointer(normX, normY, active) {
      this.pointerActive = active;
      if (active) {
        this.pointerX = Math.max(-1, Math.min(1, normX));
        this.pointerY = Math.max(-1, Math.min(1, normY));
      }
    }

    setVoiceLevel(level) {
      this.voiceLevel = Math.max(0, Math.min(1, level));
    }

    setMusicPlaying(playing) {
      this.musicPlaying = Boolean(playing);
    }

    setFollowUpRemaining(ms) {
      this.followUpRemainingMs = Math.max(0, ms);
    }

    _isLateNight() {
      const hour = new Date().getHours();
      return hour >= 0 && hour < 5;
    }

    /** Pensando com uma ferramenta em uso: é quando aparece o ícone, sempre com a cara focada. */
    _isWorking() {
      return this.assistantState === "thinking" && Boolean(this.activity);
    }

    _resolveEffectiveExpression(now) {
      if (this._isWorking()) return "focused";
      if (this.overrideMood && now < this.overrideUntil) {
        return this.overrideMood;
      }
      if (this.overrideMood && now >= this.overrideUntil) {
        this.overrideMood = null;
      }
      if (this.assistantState === "sleeping") return "sleeping";
      if (this.assistantState === "standby") {
        if (this.musicPlaying) return "dancing";
        if (this._isLateNight()) return "tired";
        return this.mood === "sleeping" ? "neutral" : this.mood;
      }
      return this.mood || "neutral";
    }

    _applyTargets(expr) {
      const s = this.s;
      s.leftW.target = 1; s.leftH.target = 1;
      s.rightW.target = 1; s.rightH.target = 1;
      s.topLidL.target = 0; s.topLidR.target = 0;
      s.topTiltL.target = 0; s.topTiltR.target = 0;
      s.browAlpha.target = 0;
      s.browLiftL.target = 0; s.browLiftR.target = 0;
      s.browAngleL.target = 0; s.browAngleR.target = 0;
      s.mouthAlpha.target = 0;
      s.mouthOpen.target = 0;
      s.mouthCurve.target = 0;
      s.mouthWidth.target = 1;
      s.headTilt.target = 0;

      if (this.assistantState === "listening") {
        s.leftW.target = 1.07; s.leftH.target = 1.09;
        s.rightW.target = 1.07; s.rightH.target = 1.09;
        s.headTilt.target = 0.05;
      }

      switch (expr) {
        case "happy":
          // Estilo Mochi "smile": olhos fofinhos erguidos pelas bochechas + sorrisinho aconchegado entre eles
          s.mouthAlpha.target = 1;
          s.mouthCurve.target = 1;
          s.mouthWidth.target = 0.86;
          break;
        case "laughing":
          // Estilo Mochi "happy": > < + bocão D vazado feliz entre os olhos
          s.mouthAlpha.target = 1;
          s.mouthOpen.target = 0.72;
          s.mouthWidth.target = 1.08;
          break;
        case "loving":
          // Opção 6 escolhida pelo Didi: corações vermelho puro + boquinha w fofa (limpo, sem bochecha)
          s.mouthAlpha.target = 1;
          s.mouthOpen.target = 0;
          s.mouthWidth.target = 0.88;
          break;
        case "kissy":
          // Carinho limpo: só olhinhos felizes fechados (sem boca e sem corações)
          s.mouthAlpha.target = 0;
          break;
        case "cool":
          s.mouthAlpha.target = 1;
          s.mouthCurve.target = 0.7;
          s.mouthWidth.target = 0.72;
          s.headTilt.target = -0.05;
          break;
        case "curious":
          s.leftW.target = 0.88; s.leftH.target = 0.88;
          s.rightW.target = 1.15; s.rightH.target = 1.15;
          s.browAlpha.target = 0.85;
          s.browLiftL.target = 4; s.browLiftR.target = -8;
          s.browAngleL.target = 0.08; s.browAngleR.target = -0.18;
          s.headTilt.target = 0.08;
          break;
        case "focused":
          // Estilo Mochi "squint": olhos estreitos determinados e limpos
          s.leftW.target = 1.12; s.leftH.target = 0.30;
          s.rightW.target = 1.12; s.rightH.target = 0.30;
          s.mouthAlpha.target = 0.9;
          s.mouthWidth.target = 0.52;
          break;
        case "surprised":
          // Opção 4 escolhida pelo Didi: Mochi Assimétrico (um olho mais alto e largo + boquinha vertical fofa)
          s.leftW.target = 0.78; s.leftH.target = 1.24;
          s.rightW.target = 1.12; s.rightH.target = 1.34;
          s.mouthAlpha.target = 1;
          s.mouthOpen.target = 0.55;
          s.mouthWidth.target = 0.42;
          break;
        case "shocked":
          s.leftW.target = 1.22; s.leftH.target = 1.28;
          s.rightW.target = 1.22; s.rightH.target = 1.28;
          s.mouthAlpha.target = 1;
          s.mouthOpen.target = 0.88;
          s.mouthWidth.target = 0.62;
          break;
        case "confused":
          s.leftW.target = 0.92; s.leftH.target = 0.84;
          s.topLidL.target = 0.18; s.topLidR.target = 0;
          s.topTiltL.target = 0.16; s.topTiltR.target = 0;
          s.rightW.target = 1.12; s.rightH.target = 1.12;
          s.browAlpha.target = 0.95;
          s.browLiftL.target = 4; s.browLiftR.target = -10;
          s.browAngleL.target = 0.22; s.browAngleR.target = -0.22;
          s.mouthAlpha.target = 0.9;
          s.mouthCurve.target = -0.35;
          s.mouthWidth.target = 0.60;
          s.headTilt.target = -0.07;
          break;
        case "embarrassed":
          // Estilo Mochi "shy": olhos baixinhos + boquinha "w" de gatinho + bochechas fofas!
          s.mouthAlpha.target = 1;
          s.mouthWidth.target = 0.82;
          break;
        case "silly":
          s.mouthAlpha.target = 1;
          s.mouthWidth.target = 0.88;
          s.headTilt.target = 0.08;
          break;
        case "winking":
          s.mouthAlpha.target = 1;
          s.mouthCurve.target = 0.9;
          s.mouthWidth.target = 0.76;
          s.headTilt.target = 0.04;
          break;
        case "sad":
          s.topLidL.target = 0.32; s.topLidR.target = 0.32;
          s.topTiltL.target = -0.44; s.topTiltR.target = 0.44;
          s.mouthAlpha.target = 0.95;
          s.mouthCurve.target = -0.85;
          s.mouthWidth.target = 0.66;
          break;
        case "crying":
          // Opção 5 escolhida pelo Didi: Olho Marejado (olhos tristes + poça azul brilhante + gotinha escorrendo!)
          s.topLidL.target = 0.32; s.topLidR.target = 0.32;
          s.topTiltL.target = -0.44; s.topTiltR.target = 0.44;
          s.mouthAlpha.target = 1;
          s.mouthCurve.target = -1;
          s.mouthWidth.target = 0.68;
          break;
        case "angry":
          s.leftH.target = 0.86; s.rightH.target = 0.86;
          s.topLidL.target = 0.38; s.topLidR.target = 0.38;
          s.topTiltL.target = 0.54; s.topTiltR.target = -0.54;
          s.mouthAlpha.target = 0.95;
          s.mouthCurve.target = -0.7;
          s.mouthWidth.target = 0.62;
          break;
        case "furious":
          s.leftW.target = 1.06; s.rightW.target = 1.06;
          s.leftH.target = 0.70; s.rightH.target = 0.70;
          s.topLidL.target = 0.42; s.topLidR.target = 0.42;
          s.topTiltL.target = 0.62; s.topTiltR.target = -0.62;
          s.browAlpha.target = 1;
          s.browLiftL.target = 12; s.browLiftR.target = 12;
          s.browAngleL.target = 0.34; s.browAngleR.target = -0.34;
          s.mouthAlpha.target = 1;
          s.mouthCurve.target = -1;
          s.mouthWidth.target = 0.76;
          break;
        case "tired":
          // Olhos semicerrados de cansaço limpos (sem risco estranho no meio!)
          s.leftH.target = 0.80; s.rightH.target = 0.80;
          s.topLidL.target = 0.46; s.topLidR.target = 0.46;
          s.topTiltL.target = -0.10; s.topTiltR.target = 0.10;
          s.mouthAlpha.target = 0.85;
          s.mouthCurve.target = -0.35;
          s.mouthWidth.target = 0.50;
          break;
        case "yawn":
          // Estilo Mochi "yawn": olhinhos fechados curvos para baixo + bocejo redondo
          s.mouthAlpha.target = 1;
          s.mouthOpen.target = 0.92;
          s.mouthWidth.target = 0.58;
          break;
        case "sleeping":
          // Estilo Mochi "sleepy": olhinhos fechados tranquilos + bolhinha de sono + z Z z
          s.leftH.target = 0.1; s.rightH.target = 0.1;
          s.mouthAlpha.target = 0.9;
          s.mouthWidth.target = 0.50;
          break;
        case "dizzy":
          // Estilo Mochi "dizzy": espirais grandes + boquinha pequena tonta entre elas
          s.mouthAlpha.target = 0.95;
          s.mouthWidth.target = 0.54;
          break;
        case "eyeroll":
          // Opção 3B escolhida pelo Didi: Giro 180° sob a pálpebra fixa (sem pupila)
          s.mouthAlpha.target = 0.95;
          s.mouthCurve.target = 0;
          s.mouthWidth.target = 0.58;
          break;
        case "dancing":
          // Onda sonora estilo Arctic Monkeys (AM)
          s.mouthAlpha.target = 0;
          break;
      }

      // Quando a Kiki está FALANDO, a boca abre suavemente no ritmo real das sílabas
      if (this.assistantState === "speaking" && expr !== "sleeping" && expr !== "dizzy" && expr !== "dancing") {
        s.mouthAlpha.target = 1;
        s.mouthOpen.target = this.voiceLevel;
        s.mouthWidth.target = 0.96 - this.voiceLevel * 0.18;
        // Revirando os olhos ela não sorri: a boca continua reta
        if (s.mouthCurve.target === 0 && expr !== "eyeroll") s.mouthCurve.target = 0.65;
      }
    }

    // =========================================================================
    // Primitivas Visuais Estilo Dasai Mochi (proporção chibi + brilho OLED)
    // =========================================================================

    /** Olho padrão squircle Mochi com brilho de borda superior direita. */
    _drawMochiEye(ex, ey, w, h, topLid, topTilt, gazeX, gazeY, options = {}) {
      const ctx = this.ctx;
      const r = Math.min(w * 0.36, h * 0.36);
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(gazeX * gazeY * 0.10);

      ctx.fillStyle = OLED_FILL;
      ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, r);
      ctx.fill();

      // Brilho especular branco na borda superior direita (assinatura do Mochi)
      ctx.shadowBlur = 0;
      if (h > 18) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, r);
        ctx.clip();
        ctx.strokeStyle = OLED_RIM;
        ctx.lineWidth = Math.max(2.5, w * 0.065);
        ctx.beginPath();
        ctx.roundRect(-w / 2 + 1, -h / 2 + 1, w - 2, h - 2, r);
        ctx.stroke();
        ctx.fillStyle = OLED_FILL;
        ctx.beginPath();
        ctx.roundRect(
          -w / 2 - 2,
          -h / 2 + Math.max(3, h * 0.05),
          w - Math.max(3, w * 0.055),
          h,
          r,
        );
        ctx.fill();
        ctx.restore();
      }

      if (options.showBlackPupil) {
        ctx.fillStyle = "#000000";
        const pr = options.smallPupil ? Math.max(3.5, w * 0.14) : Math.max(5, w * 0.23);
        ctx.beginPath();
        ctx.arc(gazeX * 4, gazeY * 3, pr, 0, Math.PI * 2);
        ctx.fill();
      }

      const effectiveLid = topLid * Math.max(0, 1 - (options.blinkVal || 0) * 1.4);
      if (effectiveLid > 0.02) {
        ctx.fillStyle = "#000000";
        const cutY = -h / 2 + h * effectiveLid;
        const tiltPx = topTilt * (h * 0.30);
        ctx.beginPath();
        ctx.moveTo(-w / 2 - 6, -h / 2 - 6);
        ctx.lineTo(w / 2 + 6, -h / 2 - 6);
        ctx.lineTo(w / 2 + 6, cutY + tiltPx);
        ctx.lineTo(-w / 2 - 6, cutY - tiltPx);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }

    /** Arco grosso e limpo (usado no happy "Arcos Espelhados" e no kissy sem boca). */
    _drawMirroredArcEye(ex, ey, w, strokeW) {
      const ctx = this.ctx;
      const rx = w * 0.56;
      ctx.save();
      ctx.strokeStyle = OLED_FILL;
      ctx.shadowColor = "rgba(255, 255, 255, 0.16)";
      ctx.shadowBlur = 6;
      ctx.lineWidth = strokeW;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(ex - rx, ey + w * 0.08);
      ctx.quadraticCurveTo(ex, ey - w * 0.48, ex + rx, ey + w * 0.08);
      ctx.stroke();
      ctx.restore();
    }

    /** Olho > ou < grosso e expressivo estilo Mochi "happy" / "winking". */
    _drawChevronEye(ex, ey, w, h, pointingRight, strokeW) {
      const ctx = this.ctx;
      const dir = pointingRight ? 1 : -1;
      const spanX = w * 0.46;
      const spanY = h * 0.32;
      ctx.save();
      ctx.translate(ex, ey);
      ctx.strokeStyle = OLED_FILL;
      ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
      ctx.shadowBlur = 6;
      ctx.lineWidth = strokeW;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.beginPath();
      ctx.moveTo(-dir * spanX, -spanY);
      ctx.lineTo(dir * spanX * 0.85, 0);
      ctx.lineTo(-dir * spanX, spanY);
      ctx.stroke();
      ctx.restore();
    }

    /** Olho de coração vermelho puro pulsando limpo (Opção 6 escolhida pelo Didi!). */
    _drawGlossyHeartEye(x, y, size, tilt = 0) {
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);

      ctx.fillStyle = "#ff1e38";
      ctx.shadowColor = "rgba(255, 30, 56, 0.50)";
      ctx.shadowBlur = 9;

      ctx.beginPath();
      ctx.moveTo(0, size * 0.46);
      ctx.bezierCurveTo(size * 0.78, -size * 0.04, size * 0.74, -size * 0.78, 0, -size * 0.30);
      ctx.bezierCurveTo(-size * 0.74, -size * 0.78, -size * 0.78, -size * 0.04, 0, size * 0.46);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    /** Espiral grossa hipnótica estilo Mochi "dizzy". */
    _drawSpiral(x, y, maxR, rot, lineW) {
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.strokeStyle = OLED_FILL;
      ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
      ctx.shadowBlur = 5;
      ctx.lineWidth = lineW;
      ctx.lineCap = "round";
      ctx.beginPath();
      const turns = 2.4;
      const steps = 46;
      for (let i = 0; i <= steps; i++) {
        const p = i / steps;
        const a = p * turns * Math.PI * 2;
        const rad = p * maxR;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    /** Gotinha de lágrima azul brilhante (usada no crying Opção 5 — Olho Marejado). */
    _drawBlueTearDrop(x, y, r, alpha = 1) {
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "#38bdf8";
      ctx.shadowColor = "rgba(56, 189, 248, 0.55)";
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.4);
      ctx.bezierCurveTo(r * 0.95, -r * 0.2, r, r, 0, r * 1.1);
      ctx.bezierCurveTo(-r, r, -r * 0.95, -r * 0.2, 0, -r * 1.4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    /** Opção 5 escolhida pelo Didi: Olho Marejado (poça azul cintilando na base + gotinha escorrendo). */
    _drawTearyEyeOverlay(ex, ey, w, h, t, side, unit) {
      const ctx = this.ctx;
      const shimmer = 0.82 + 0.18 * Math.sin(t * 5.0);

      // Poça azul brilhante na base do olho
      ctx.save();
      ctx.fillStyle = "rgba(56, 189, 248, 0.92)";
      ctx.shadowColor = "rgba(56, 189, 248, 0.52)";
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.ellipse(ex, ey + h * 0.42, w * 0.52, Math.max(4, h * 0.13) * shimmer, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Gotinha azul delicada escorrendo pelo canto externo
      const p = (t * 0.72 + (side > 0 ? 0.45 : 0)) % 1;
      const alpha = Math.sin(p * Math.PI);
      const tx = ex + side * w * 0.30;
      const ty = ey + h * 0.48 + p * unit * 0.72;
      this._drawBlueTearDrop(tx, ty, Math.max(4, unit * 0.095), alpha);
    }

    /** Opção 5 escolhida pelo Didi: Encolhida (> w <) com bochechas rosadas afastadas! */
    _drawShyEyeAndBlush(ex, ey, w, h, side, unit, t) {
      const ctx = this.ctx;
      const pulse = 1 + Math.sin(t * 3.8) * 0.05;
      // Bochecha oval rosada mais afastada abaixo do canto externo do olho
      ctx.save();
      ctx.fillStyle = "rgba(255, 122, 168, 0.72)";
      ctx.shadowColor = "rgba(255, 110, 160, 0.45)";
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.ellipse(
        ex + side * unit * 0.28,
        ey + unit * 0.36,
        unit * 0.24 * pulse,
        unit * 0.13 * pulse,
        side * 0.10,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.restore();

      // Olhinho > < apertadinho de vergonha
      this._drawChevronEye(ex, ey - unit * 0.02, w * 0.82, h * 0.66, side < 0, Math.max(5.5, unit * 0.095));
    }

    /** Óculos escuros estilosos estilo Mochi com reflexo diagonal. */
    _drawCoolGlasses(cx, cy, spacing, unit, gazeX, gazeY) {
      const ctx = this.ctx;
      const gx = cx + gazeX * unit * 0.24;
      const gy = cy + gazeY * unit * 0.14 - unit * 0.04;
      const lensW = unit * 0.88;
      const lensH = unit * 0.54;
      const bridge = spacing * 0.94;

      ctx.save();
      ctx.fillStyle = OLED_FILL;
      ctx.strokeStyle = OLED_FILL;
      ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
      ctx.shadowBlur = 6;
      ctx.lineWidth = Math.max(4, unit * 0.085);

      ctx.beginPath();
      ctx.roundRect(gx - bridge - lensW / 2, gy - lensH / 2, lensW, lensH, [8, 8, 22, 22]);
      ctx.roundRect(gx + bridge - lensW / 2, gy - lensH / 2, lensW, lensH, [8, 8, 22, 22]);
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(gx - bridge + lensW * 0.40, gy - lensH * 0.28);
      ctx.lineTo(gx + bridge - lensW * 0.40, gy - lensH * 0.28);
      ctx.stroke();

      // Reflexos diagonais duplos elegantes
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#000000";
      ctx.lineCap = "round";
      for (const side of [-1, 1]) {
        const lx = gx + side * bridge;
        ctx.lineWidth = Math.max(3.5, unit * 0.055);
        ctx.beginPath();
        ctx.moveTo(lx - lensW * 0.24, gy + lensH * 0.18);
        ctx.lineTo(lx + lensW * 0.02, gy - lensH * 0.22);
        ctx.stroke();

        ctx.lineWidth = Math.max(2, unit * 0.030);
        ctx.beginPath();
        ctx.moveTo(lx - lensW * 0.04, gy + lensH * 0.16);
        ctx.lineTo(lx + lensW * 0.16, gy - lensH * 0.14);
        ctx.stroke();
      }
      ctx.restore();
    }

    /**
     * Onda sonora estilo Arctic Monkeys (AM) em 60 FPS:
     * deslize lento, fluido e hipnótico nos dois lóbulos (sem efeito estroboscópico/tremido).
     */
    _drawAMWaveform(cx, cy, unit, t) {
      const ctx = this.ctx;
      const halfW = unit * 1.44;
      const samples = 240;
      const strokeW = Math.max(3.8, unit * 0.058);

      // Respiração única bem suave nos lóbulos (zero tremor!)
      const beat = 0.88 + 0.12 * Math.sin(t * 2.4);
      const maxAmp = unit * 0.54 * beat;

      ctx.save();
      ctx.strokeStyle = OLED_RIM;
      ctx.shadowColor = "rgba(255, 255, 255, 0.20)";
      ctx.shadowBlur = 7;
      ctx.lineWidth = strokeW;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = (i / samples) * 2 - 1;
        const x = cx + u * halfW;

        // Envelope de 2 lóbulos idêntico à capa AM: picos suaves em ±0.5, estreitamento no centro
        const lobe = Math.pow(Math.sin(Math.PI * Math.abs(u)), 1.18);
        const sidePulse = 1 + 0.05 * Math.sin(t * 1.9 + (u < 0 ? 0 : Math.PI));
        const env = (0.15 + 0.85 * lobe) * sidePulse;

        // Onda portadora fluindo devagar e sedosa (sem tremido/strobe)
        const phase = u * Math.PI * 14.5 - t * 2.3;
        const y = cy + Math.sin(phase) * maxAmp * env;

        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    _drawActivityIcon(w, h, t, unit) {
      // Sem notinha musical: música ativa usa a onda sonora (dancing) em tela cheia!
      if (!this._isWorking() || this.activity === "controlling_music") return;
      const ctx = this.ctx;
      const ix = w / 2 + Math.min(w * 0.36, unit * 0.90);
      const iy = h / 2 - Math.min(h * 0.36, unit * 0.96);
      const pulse = 0.55 + Math.sin(t * 5) * 0.25;

      ctx.save();
      ctx.translate(ix, iy);
      ctx.strokeStyle = `rgba(230,230,230,${pulse.toFixed(2)})`;
      ctx.fillStyle = `rgba(230,230,230,${pulse.toFixed(2)})`;
      ctx.lineWidth = 2.2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (this.activity === "searching_web") {
        ctx.beginPath();
        ctx.arc(-2, -2, 7, 0, Math.PI * 2);
        ctx.moveTo(3, 3); ctx.lineTo(9, 9);
        ctx.stroke();
      } else if (this.activity === "checking_weather") {
        ctx.beginPath();
        ctx.arc(-4, 2, 5, Math.PI * 0.5, Math.PI * 1.5);
        ctx.arc(1, -2, 6, Math.PI, Math.PI * 2);
        ctx.arc(6, 2, 4.5, -Math.PI * 0.5, Math.PI * 0.5);
        ctx.closePath();
        ctx.stroke();
      } else if (this.activity === "smart_home") {
        ctx.beginPath();
        ctx.arc(0, -2, 6.5, Math.PI * 0.8, Math.PI * 2.2);
        ctx.moveTo(-3.5, 5); ctx.lineTo(3.5, 5);
        ctx.moveTo(-2.5, 8.5); ctx.lineTo(2.5, 8.5);
        ctx.stroke();
      } else if (this.activity === "setting_timer") {
        ctx.beginPath();
        ctx.arc(0, 1, 8, 0, Math.PI * 2);
        ctx.moveTo(0, 1); ctx.lineTo(0, -4);
        ctx.moveTo(0, 1); ctx.lineTo(4, 3);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.roundRect(-8, -6, 16, 12, 2.5);
        ctx.moveTo(-8, -4); ctx.lineTo(0, 1.5); ctx.lineTo(8, -4);
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawExpressionDecorations(expr, leftPos, rightPos, cx, cy, unit, t) {
      const ctx = this.ctx;
      ctx.save();
      ctx.strokeStyle = OLED_FILL;
      ctx.fillStyle = OLED_FILL;
      ctx.lineCap = "round";

      if (expr === "confused") {
        ctx.font = `700 ${Math.round(unit * 0.36)}px ui-sans-serif, system-ui, sans-serif`;
        ctx.fillText("?", rightPos.ex + rightPos.w * 0.52, rightPos.ey - rightPos.h * 0.45 + Math.sin(t * 4) * 3);
      } else if (expr === "shocked") {
        ctx.lineWidth = Math.max(2.5, unit * 0.042);
        const ty = Math.min(leftPos.ey, rightPos.ey) - leftPos.h * 0.64;
        for (let i = -1; i <= 1; i++) {
          ctx.beginPath();
          ctx.moveTo(cx + i * unit * 0.13, ty - 11);
          ctx.lineTo(cx + i * unit * 0.13, ty + 2);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.ellipse(rightPos.ex + rightPos.w * 0.68, rightPos.ey - 4 + Math.sin(t * 5) * 3, 4, 7, 0.15, 0, Math.PI * 2);
        ctx.fill();
      } else if (expr === "furious") {
        // Símbolo clássico de irritação (💢) em VERMELHO vivo na posição superior direita!
        const vx = rightPos.ex + rightPos.w * 0.72;
        const vy = rightPos.ey - rightPos.h * 0.65;
        const scale = 1 + Math.sin(t * 11) * 0.09;
        const gap = Math.max(4, unit * 0.055);
        const arm = Math.max(7, unit * 0.090);
        ctx.translate(vx, vy);
        ctx.scale(scale, scale);
        ctx.strokeStyle = "#ff3b3b";
        ctx.shadowColor = "rgba(255, 59, 59, 0.55)";
        ctx.shadowBlur = 8;
        ctx.lineWidth = Math.max(3, unit * 0.048);
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.beginPath();
          ctx.moveTo(sx * (gap + arm), sy * gap);
          ctx.quadraticCurveTo(sx * gap, sy * gap, sx * gap, sy * (gap + arm));
          ctx.stroke();
        }
      } else if (expr === "sleeping") {
        // Bolhinha de sono inflando devagar (estilo Mochi "sleepy"), bem limpo sem Zzz
        const midX = (leftPos.ex + rightPos.ex) / 2;
        const midY = (leftPos.ey + rightPos.ey) / 2;
        const bRadius = unit * (0.08 + (Math.sin(t * 1.9) * 0.5 + 0.5) * 0.11);
        ctx.save();
        ctx.fillStyle = "rgba(220, 220, 220, 0.34)";
        ctx.strokeStyle = OLED_FILL;
        ctx.lineWidth = Math.max(2, unit * 0.032);
        ctx.beginPath();
        ctx.arc(midX + unit * 0.14, midY + unit * 0.08 - bRadius * 0.45, bRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    }

    /** Opção 3B escolhida pelo Didi: revirada de olhos 180° (esq -> topo -> dir) sob pálpebra fixa, sem pupila. */
    _drawEyeRoll3B(cx, cy, baseW, baseH, spacing, unit, now) {
      const ctx = this.ctx;
      const smoothstep = (a, b, x) => {
        const v = Math.max(0, Math.min(1, (x - a) / (b - a)));
        return v * v * (3 - 2 * v);
      };
      const cycleMs = 3400;
      const p = ((now - this.eyerollStartedAt) % cycleMs) / cycleMs;
      const enter = smoothstep(0.06, 0.18, p);
      const exit = 1 - smoothstep(0.76, 0.94, p);
      const active = enter * exit;
      const sweep = smoothstep(0.10, 0.74, p);
      const theta = Math.PI + sweep * Math.PI;
      const arcX = Math.cos(theta);
      const arcY = Math.sin(theta);

      const gx = arcX * unit * 0.27 * active;
      const gy = (arcY * unit * 0.39 - unit * 0.07) * active;
      const ceilingY = cy - baseH * 0.52 + active * unit * 0.16;

      for (const side of [-1, 1]) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, ceilingY, this.width, this.height);
        ctx.clip();
        this._drawMochiEye(
          cx + side * spacing + gx,
          cy + gy,
          baseW,
          baseH,
          0,
          0,
          arcX * -0.8 * active,
          arcY * 0.35 * active,
        );
        ctx.restore();
      }
    }

    _render(now, k = 1) {
      const t = now / 1000;
      const w = this.width;
      const h = this.height;
      const unit = Math.max(54, Math.min(w, h) * 0.31);
      const expr = this._resolveEffectiveExpression(now);

      if (expr === "eyeroll" && this._lastExpr !== "eyeroll") {
        this.eyerollStartedAt = now;
      }
      this._lastExpr = expr;

      this._applyTargets(expr);
      if (expr === "crying") this.s.browAlpha.stopAt(0); // a sobrancelha da raiva piscava no começo do choro

      // Comportamento do olhar
      if (expr === "sleeping") {
        this.s.gazeX.target = 0;
        this.s.gazeY.target = 0.10 + Math.sin(t * 1.3) * 0.03;
      } else if (this.assistantState === "thinking") {
        this.s.gazeX.target = Math.sin(t * 2.0) * 0.65;
        this.s.gazeY.target = -0.44 + Math.cos(t * 2.5) * 0.08;
      } else if (this.assistantState === "listening" && this.followUpRemainingMs > 0 && this.followUpRemainingMs < 1500) {
        this.s.gazeX.target = 0.42;
        this.s.gazeY.target = -0.14;
      } else if (this.assistantState === "listening") {
        this.s.gazeX.target = 0;
        this.s.gazeY.target = -0.05;
      } else if (this.pointerActive && expr !== "dizzy") {
        this.s.gazeX.target = this.pointerX;
        this.s.gazeY.target = this.pointerY;
      } else {
        if (now > this.nextSaccadeAt) {
          const r = Math.random();
          if (r < 0.38) {
            this.idleGazeX = 0; this.idleGazeY = 0;
          } else {
            this.idleGazeX = (Math.random() - 0.5) * 1.15;
            this.idleGazeY = (Math.random() - 0.5) * 0.50;
          }
          this.nextSaccadeAt = now + 1500 + Math.random() * 2600;
        }
        this.s.gazeX.target = this.idleGazeX;
        this.s.gazeY.target = this.idleGazeY;
      }

      // Piscadas naturais (sem glitch em expressões com pálpebra assimétrica como confused)
      if (!NO_BLINK_EXPRESSIONS.has(expr) && now > this.nextBlinkAt) {
        const isSlowNight = this._isLateNight() && this.assistantState === "standby";
        this.s.blink.target = 1;
        setTimeout(() => { this.s.blink.target = 0; }, isSlowNight ? 180 : 105);
        this.nextBlinkAt = now + (isSlowNight ? 3800 : 2300) + Math.random() * 3400;
      }

      // Passo das molas
      const gazeX = this.s.gazeX.step(k);
      const gazeY = this.s.gazeY.step(k);
      const headTilt = this.s.headTilt.step(k);
      const leftW = this.s.leftW.step(k);
      const leftH = this.s.leftH.step(k);
      const rightW = this.s.rightW.step(k);
      const rightH = this.s.rightH.step(k);
      const topLidL = this.s.topLidL.step(k);
      const topLidR = this.s.topLidR.step(k);
      const topTiltL = this.s.topTiltL.step(k);
      const topTiltR = this.s.topTiltR.step(k);
      const browAlpha = this.s.browAlpha.step(k);
      // Ao sumir, a mola passava do zero e voltava: a sobrancelha reaparecia por um instante
      if (browAlpha < 0) this.s.browAlpha.stopAt(0);
      const browLiftL = this.s.browLiftL.step(k);
      const browLiftR = this.s.browLiftR.step(k);
      const browAngleL = this.s.browAngleL.step(k);
      const browAngleR = this.s.browAngleR.step(k);
      const mouthAlpha = this.s.mouthAlpha.step(k);
      const mouthOpen = this.s.mouthOpen.step(k);
      const mouthCurve = this.s.mouthCurve.step(k);
      const mouthWidth = this.s.mouthWidth.step(k);
      const bounceY = this.s.bounceY.step(k);
      const blinkVal = this.s.blink.step(k);

      // Fundo preto absoluto OLED
      const ctx = this.ctx;
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, w, h);

      // Modo dancing: Onda sonora estilo Arctic Monkeys (AM) em 60 FPS!
      if (expr === "dancing") {
        this._drawAMWaveform(w / 2, h / 2, unit, t);
        this._drawActivityIcon(w, h, t, unit);
        return;
      }

      // Movimentos corporais orgânicos
      const breath = Math.sin(t * 2.0) * (expr === "sleeping" ? unit * 0.045 : unit * 0.032);
      const laughBounce = expr === "laughing" ? Math.abs(Math.sin(t * 14)) * -unit * 0.08 : 0;
      const happySway = expr === "happy" || expr === "kissy" ? Math.sin(t * 3.0) * unit * 0.03 : 0;
      const furiousShakeX = expr === "furious" ? Math.sin(t * 48) * unit * 0.04 : 0;
      const dizzyTilt = expr === "dizzy" ? Math.sin(t * 6.0) * 0.11 : 0;
      const yawnProgress = expr === "yawn" ? Math.pow((Math.sin(t * 1.7 - Math.PI / 2) + 1) / 2, 0.75) : 0;
      const yawnTilt = expr === "yawn" ? yawnProgress * 0.07 : 0;

      const cx = w / 2 + furiousShakeX;
      const cy = h / 2 + bounceY + breath + laughBounce + happySway;

      // Proporções Mochi chibi: olhos bem espaçados com a boca aconchegada entre eles!
      const baseW = unit * 0.64;
      const baseH = unit * 0.90;
      const yaw = gazeX * 0.42;
      const spacing = unit * 0.68 * Math.cos(yaw * 0.62);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(headTilt + dizzyTilt + yawnTilt);
      ctx.translate(-cx, -cy);

      const computeEyePos = (side, wScale, hScale) => {
        const eyeAngle = yaw + side * 0.26;
        const perspX = Math.max(0.66, Math.cos(eyeAngle));
        const perspY = 1 - Math.abs(gazeX) * 0.05 * (side * gazeX > 0 ? 1 : -0.3);
        const blinkStretchW = 1 + blinkVal * 0.14;
        const ew = baseW * wScale * perspX * blinkStretchW;
        const eh = Math.max(6, baseH * hScale * perspY * (1 - blinkVal * 0.92));
        const ex = cx + gazeX * unit * 0.25 + side * spacing;
        const ey = cy + gazeY * unit * 0.16 + Math.abs(eyeAngle) * unit * 0.04;
        return { ex, ey, w: ew, h: eh };
      };

      const leftPos = computeEyePos(-1, leftW, leftH);
      const rightPos = computeEyePos(1, rightW, rightH);
      const thickStroke = Math.max(6, unit * 0.105);

      // Renderização especializada dos olhos conforme o estilo Mochi
      if (expr === "cool") {
        this._drawCoolGlasses(cx, cy, spacing, unit, gazeX, gazeY);
      } else if (expr === "happy" || expr === "kissy") {
        // Opção 2 escolhida pelo Didi: Arcos Espelhados limpos e grossos!
        this._drawMirroredArcEye(leftPos.ex, leftPos.ey, baseW * 1.14, thickStroke);
        this._drawMirroredArcEye(rightPos.ex, rightPos.ey, baseW * 1.14, thickStroke);
      } else if (expr === "laughing") {
        // > < grossos e expressivos (estilo Mochi "happy"!)
        this._drawChevronEye(leftPos.ex, leftPos.ey - unit * 0.04, baseW * 1.15, baseH * 0.9, true, thickStroke);
        this._drawChevronEye(rightPos.ex, rightPos.ey - unit * 0.04, baseW * 1.15, baseH * 0.9, false, thickStroke);
      } else if (expr === "loving") {
        // Opção 6 escolhida pelo Didi: corações vermelho puro pulsando suave
        const beat = 1 + Math.sin(t * 5.2) * 0.055;
        this._drawGlossyHeartEye(leftPos.ex, leftPos.ey - unit * 0.08, unit * 0.56 * beat, -0.05);
        this._drawGlossyHeartEye(rightPos.ex, rightPos.ey - unit * 0.08, unit * 0.56 * beat, 0.05);
      } else if (expr === "dizzy") {
        // Espirais grossas estilo Mochi "dizzy"
        this._drawSpiral(leftPos.ex, leftPos.ey - unit * 0.02, unit * 0.38, t * 7.0, Math.max(4.5, unit * 0.068));
        this._drawSpiral(rightPos.ex, rightPos.ey - unit * 0.02, unit * 0.38, -t * 7.0, Math.max(4.5, unit * 0.068));
      } else if (expr === "eyeroll") {
        // Opção 3B escolhida pelo Didi: olhos brancos normais girando 180° sob a pálpebra fixa
        this._drawEyeRoll3B(cx, cy, baseW, baseH, spacing, unit, now);
      } else if (expr === "crying") {
        // Opção 5 escolhida pelo Didi: Olho Marejado (olhos squircle tristes + poça azul + gotinha!)
        this._drawMochiEye(leftPos.ex, leftPos.ey, leftPos.w, leftPos.h, topLidL, topTiltL, gazeX, gazeY, { blinkVal });
        this._drawMochiEye(rightPos.ex, rightPos.ey, rightPos.w, rightPos.h, topLidR, topTiltR, gazeX, gazeY, { blinkVal });
        this._drawTearyEyeOverlay(leftPos.ex, leftPos.ey, leftPos.w, leftPos.h, t, -1, unit);
        this._drawTearyEyeOverlay(rightPos.ex, rightPos.ey, rightPos.w, rightPos.h, t, 1, unit);
      } else if (expr === "embarrassed") {
        // Opção 5 escolhida pelo Didi: Encolhida (> w <) com bochechas rosadas afastadas!
        this._drawShyEyeAndBlush(leftPos.ex, leftPos.ey, baseW * 0.98, baseH, -1, unit, t);
        this._drawShyEyeAndBlush(rightPos.ex, rightPos.ey, baseW * 0.98, baseH, 1, unit, t);
      } else if (expr === "winking") {
        // Esquerdo squircle Mochi + direito chevron > piscando!
        this._drawMochiEye(leftPos.ex, leftPos.ey, leftPos.w, leftPos.h, 0, 0, gazeX, gazeY);
        this._drawChevronEye(rightPos.ex, rightPos.ey, baseW * 1.05, baseH * 0.82, false, thickStroke);
      } else if (expr === "silly") {
        this._drawMochiEye(leftPos.ex, leftPos.ey, leftPos.w * 1.08, leftPos.h * 1.05, 0, 0, gazeX, gazeY, { showBlackPupil: true });
        this._drawChevronEye(rightPos.ex, rightPos.ey, baseW * 1.02, baseH * 0.80, false, thickStroke);
      } else if (expr === "sleeping") {
        // Traços horizontais grossos fofos (estilo Mochi "sleepy")
        ctx.save();
        ctx.strokeStyle = OLED_FILL;
        ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
        ctx.shadowBlur = 5;
        ctx.lineWidth = Math.max(5.5, unit * 0.088);
        ctx.lineCap = "round";
        for (const pos of [leftPos, rightPos]) {
          const rx = baseW * 0.52;
          ctx.beginPath();
          ctx.moveTo(pos.ex - rx, pos.ey + unit * 0.02);
          ctx.quadraticCurveTo(pos.ex, pos.ey + unit * 0.10, pos.ex + rx, pos.ey + unit * 0.02);
          ctx.stroke();
        }
        ctx.restore();
      } else if (expr === "yawn") {
        // Opção 2 escolhida pelo Didi: Arcos Macios voltados pra baixo + bocejo O suave!
        ctx.save();
        ctx.strokeStyle = OLED_FILL;
        ctx.shadowColor = "rgba(255, 255, 255, 0.16)";
        ctx.shadowBlur = 5;
        ctx.lineWidth = Math.max(6, unit * 0.11);
        ctx.lineCap = "round";
        for (const pos of [leftPos, rightPos]) {
          const rx = baseW * 0.48;
          const dip = unit * (0.16 + yawnProgress * 0.08);
          ctx.beginPath();
          ctx.moveTo(pos.ex - rx, pos.ey - unit * 0.04);
          ctx.quadraticCurveTo(pos.ex, pos.ey + dip, pos.ex + rx, pos.ey - unit * 0.04);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        const isShocked = expr === "shocked";
        const trembleX = isShocked ? Math.sin(t * 38) * 1.6 : 0;
        this._drawMochiEye(leftPos.ex + trembleX, leftPos.ey, leftPos.w, leftPos.h, topLidL, topTiltL, gazeX, gazeY, {
          showBlackPupil: isShocked,
          smallPupil: isShocked,
          blinkVal,
        });
        this._drawMochiEye(rightPos.ex - trembleX, rightPos.ey, rightPos.w, rightPos.h, topLidR, topTiltR, gazeX, gazeY, {
          showBlackPupil: isShocked,
          smallPupil: isShocked,
          blinkVal,
        });
      }

      // Sobrancelhas minimalistas (só nas expressões que realmente precisam)
      if (browAlpha > 0.03 && expr !== "sleeping" && expr !== "cool" && expr !== "dizzy") {
        for (const [pos, lift, ang] of [
          [leftPos, browLiftL, browAngleL],
          [rightPos, browLiftR, browAngleR],
        ]) {
          ctx.save();
          ctx.translate(pos.ex, pos.ey - pos.h / 2 - unit * 0.14 + lift);
          ctx.rotate(ang);
          ctx.strokeStyle = `rgba(230,230,230,${browAlpha.toFixed(2)})`;
          ctx.lineWidth = Math.max(4, unit * 0.070);
          ctx.lineCap = "round";
          const bw = Math.max(20, pos.w * 0.78);
          ctx.beginPath();
          ctx.moveTo(-bw / 2, 0);
          ctx.quadraticCurveTo(0, -3, bw / 2, 0);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Boca estilo Mochi chibi: aconchegada entre a metade inferior dos olhos!
      if (mouthAlpha > 0.03) {
        ctx.save();
        const midX = (leftPos.ex + rightPos.ex) / 2;
        const midY = (leftPos.ey + rightPos.ey) / 2;
        const mx = midX;
        // Posição chibi fofa (bem próxima à linha inferior dos olhos, igual ao Mochi!)
        const isHighMouth = expr === "embarrassed" || expr === "dizzy" || expr === "sleeping";
        const my = midY + unit * (isHighMouth ? 0.16 : 0.30);
        const mw = unit * 0.24 * mouthWidth;
        const strokeW = Math.max(4, unit * 0.068);

        ctx.strokeStyle = `rgba(230,230,230,${mouthAlpha.toFixed(2)})`;
        ctx.fillStyle = `rgba(230,230,230,${mouthAlpha.toFixed(2)})`;
        ctx.shadowColor = "rgba(255, 255, 255, 0.14)";
        ctx.shadowBlur = 4;
        ctx.lineWidth = strokeW;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (expr === "furious" && this.assistantState !== "speaking") {
          const steps = 4;
          const stepW = (mw * 2) / steps;
          const amp = unit * 0.072;
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const px = mx - mw + i * stepW;
            const py = my + (i % 2 === 0 ? amp * 0.5 : -amp * 0.7);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        } else if ((expr === "embarrassed" || expr === "loving") && this.assistantState !== "speaking") {
          // Boquinha "w" de gatinho fofa (embarrassed e loving Opção 6!)
          const wSpan = mw * 0.92;
          const wH = unit * 0.14;
          const wy = expr === "loving" ? my + unit * 0.08 : my;
          ctx.beginPath();
          ctx.moveTo(mx - wSpan, wy - wH * 0.40);
          ctx.quadraticCurveTo(mx - wSpan * 0.48, wy + wH, mx, wy - wH * 0.20);
          ctx.quadraticCurveTo(mx + wSpan * 0.48, wy + wH, mx + wSpan, wy - wH * 0.40);
          ctx.stroke();
        } else if (expr === "silly" && this.assistantState !== "speaking") {
          // Boquinha "w" + linguinha fofa aparecendo
          const wSpan = mw * 0.88;
          const wH = unit * 0.11;
          ctx.beginPath();
          ctx.moveTo(mx - wSpan, my - wH * 0.3);
          ctx.quadraticCurveTo(mx - wSpan * 0.45, my + wH, mx, my - wH * 0.15);
          ctx.quadraticCurveTo(mx + wSpan * 0.45, my + wH, mx + wSpan, my - wH * 0.3);
          ctx.stroke();
          // Linguinha U
          ctx.beginPath();
          ctx.arc(mx + wSpan * 0.15, my + wH * 0.55, wSpan * 0.34, 0, Math.PI);
          ctx.fill();
        } else if (expr === "crying" && this.assistantState !== "speaking") {
          // Boquinha triste bem firme entre as cascatas (estilo Mochi "weeping")
          ctx.beginPath();
          ctx.moveTo(mx - mw * 0.85, my + unit * 0.08);
          ctx.quadraticCurveTo(mx, my - unit * 0.14, mx + mw * 0.85, my + unit * 0.08);
          ctx.stroke();
        } else if (expr === "sleeping") {
          // Boquinha pequena dormindo (oval vazada suave)
          ctx.beginPath();
          ctx.ellipse(mx, my + unit * 0.05, mw * 0.65, unit * 0.065, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (expr === "dizzy") {
          // Boquinha tonta fofinha (pequena curva inchada estilo Mochi "dizzy")
          ctx.beginPath();
          ctx.ellipse(mx, my + unit * 0.08, mw * 0.55, unit * 0.065, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (expr === "focused" && this.assistantState !== "speaking") {
          // Linha neutra concentrada (estilo Mochi "squint")
          ctx.beginPath();
          ctx.moveTo(mx - mw * 0.75, my + unit * 0.04);
          ctx.lineTo(mx + mw * 0.75, my + unit * 0.04);
          ctx.stroke();
        } else if (expr === "surprised" && this.assistantState !== "speaking") {
          // Boquinha vertical fofinha preenchida estilo Mochi "surprised" (Opção 4)
          ctx.beginPath();
          ctx.ellipse(mx - unit * 0.08, my + unit * 0.08, unit * 0.11, unit * 0.18, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (expr === "yawn" && this.assistantState !== "speaking") {
          // Bocejo O abrindo e relaxando suavemente (Opção 2 escolhida pelo Didi!)
          const rx = unit * (0.14 + yawnProgress * 0.14);
          const ry = unit * (0.11 + yawnProgress * 0.30);
          ctx.lineWidth = Math.max(4.5, unit * 0.085);
          ctx.beginPath();
          ctx.ellipse(mx, my + unit * 0.14, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (expr === "shocked") {
          // Boca "O" vazada limpa
          const rx = Math.max(6, mw * 0.72);
          const ry = Math.max(8, unit * 0.24 * Math.max(0.45, mouthOpen));
          ctx.beginPath();
          ctx.ellipse(mx, my + ry * 0.20, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (mouthOpen > 0.10) {
          // Boca aberta falando / rindo / amando: estilo Mochi "happy" & "love"!
          // Contorno branco limpo em "D" com interior escuro + filete brilhante no lábio superior!
          const drop = Math.min(unit * 0.34, unit * 0.36 * mouthOpen);
          const mTop = my - unit * 0.04;
          ctx.beginPath();
          ctx.moveTo(mx - mw, mTop);
          ctx.lineTo(mx + mw, mTop);
          ctx.bezierCurveTo(
            mx + mw * 1.02, mTop + drop * 1.38,
            mx - mw * 1.02, mTop + drop * 1.38,
            mx - mw, mTop,
          );
          ctx.closePath();
          ctx.fillStyle = "#000000";
          ctx.fill();
          ctx.stroke();

          // Barra superior estilosa estilo Mochi (quando bem aberta)
          if (drop > unit * 0.12) {
            ctx.fillStyle = OLED_RIM;
            ctx.beginPath();
            ctx.roundRect(mx - mw * 0.88, mTop - strokeW * 0.25, mw * 1.76, Math.max(4, drop * 0.26), 4);
            ctx.fill();
          }
        } else if (expr === "happy") {
          // Sorriso espelhado no mesmo traço limpo dos olhos (Opção 2 escolhida pelo Didi!)
          ctx.lineWidth = Math.max(5, unit * 0.092);
          ctx.beginPath();
          ctx.moveTo(mx - mw * 1.12, my + unit * 0.04);
          ctx.quadraticCurveTo(mx, my + unit * 0.34, mx + mw * 1.12, my + unit * 0.04);
          ctx.stroke();
        } else if (expr === "cool") {
          // Sorriso de canto confiante (smirk)
          ctx.beginPath();
          ctx.moveTo(mx - mw * 0.65, my + unit * 0.04);
          ctx.quadraticCurveTo(mx + mw * 0.20, my + unit * 0.10, mx + mw * 0.85, my - unit * 0.06);
          ctx.stroke();
        } else {
          // Linha expressiva limpa (sorriso delicado ou tristeza)
          ctx.beginPath();
          ctx.moveTo(mx - mw * 0.82, my);
          ctx.quadraticCurveTo(mx, my + mouthCurve * unit * 0.18, mx + mw * 0.82, my);
          ctx.stroke();
        }
        ctx.restore();
      }

      this._drawExpressionDecorations(expr, leftPos, rightPos, cx, cy, unit, t);
      ctx.restore();

      // Mini-ícone discreto de atividade
      this._drawActivityIcon(w, h, t, unit);
    }
  }

  global.KIKI_EXPRESSIONS = KIKI_EXPRESSIONS;
  global.KikiFaceEngine = KikiFaceEngine;
})(window);
