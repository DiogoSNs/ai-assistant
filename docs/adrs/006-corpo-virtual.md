# ADR #006 — O Corpo Virtual da Kiki (Motor Vetorial 60 FPS + Escalas Mochi + PWA)

- **Data:** 2026-12-23
- **Status:** Implementado e Aprovado pelo Didi
- **Etapa:** Etapa 5 — O "Corpo" Virtual (PC + Android Antigo PWA)

## Contexto

Queremos dar à Kiki um rosto vivo, carismático e humano na mesa (PC e Android antigo em tela cheia PWA), mantendo compatibilidade visual direta com a futura telinha redonda do ESP32-S3 (Etapa 7).

## Decisões Arquiteturais

1. **Estética OLED Unificada (Moldura Redonda como Padrão, sem LED no Topo):**
   - Fundo `#000000` absoluto, olhos *squircle* em branco OLED suave (`#e6e6e6`) com filete de brilho `#ffffff` no topo-direita (casando 1:1 com a paleta e proporção dos GIFs locais) e acentos seletivos de cor apenas onde ampliam a expressividade: lágrimas azul-celeste no `crying`, símbolo `💢` vermelho no `furious`, corações vermelho puro `#ff1e38` no `loving` e bochechas rosadas no `embarrassed`.
   - Em repouso (`neutral`), exibe apenas os dois olhos minimalistas; boca e sobrancelhas surgem sob demanda com física de mola (*Hooke's Law*, amortecimento crítico na boca para eliminar tremores) e perspectiva 3D esférica.
   - **Moldura Redonda** ativa por padrão (simulando o futuro visor redondo do ESP32-S3), com alternância rápida para **Tela Cheia OLED** no painel lateral.

2. **Separação Híbrida de Papéis (Conversa Vetorial vs. Standby Mochi GIFs):**
   - **Durante a conversa (`listening`, `thinking`, `speaking`):** utiliza exclusivamente o **Motor Vetorial 60 FPS (`kiki-face.js`)** — 24 expressões autorais com boca sincronizada em tempo real à faixa vocal humana via Web Audio API (`decodeAudioData` + `AudioBufferSourceNode` + `AnalyserNode`).
   - **Em `standby` (na mesa sem conversa ativa):** suporta GIFs opcionais armazenados localmente em `backend/data/mochi-gifs/` (**gitignored** para respeitar os direitos autorais da Dasai / `Contraill/mochi`):
     - **Clique calmo em `standby`:** avança degrau por degrau nas **Escalas Emocionais por Contato** (*Alegria & Carinho*, *Irritação*, *Zoeira & Estilo*, *Susto & Tonta*, *Sensível*, *Preguiça & Sono*, *Reações Extras*).
     - **Ociosidade (~22–34s sem interação):** dispara 1 GIF aleatório espontâneo (sem escala) por alguns segundos e retorna suavemente aos olhos vetoriais.
     - **Wake word `"Kiki"`:** interrompe qualquer GIF imediatamente para o motor vetorial assumir a conversa.

3. **20 Humores Semânticos no Protocolo + Memória de `lastMood`:**
   - `AssistantMoodSchema` padronizado com 20 humores (`neutral`, `happy`, `laughing`, `loving`, `kissy`, `cool`, `curious`, `focused`, `surprised`, `shocked`, `confused`, `embarrassed`, `silly`, `winking`, `sad`, `crying`, `angry`, `furious`, `eyeroll`, `tired`).
   - `BrainService` acompanha `lastMood` e injeta o guia expressivo no modo `playful` (`personality.ts`) para evitar repetição monótona de `happy`/`neutral`, ampliar variedade de piadas fora do nicho de TI e usar `confused` em ambiguidades/falhas.
   - Pronúncia ajustada do nome `"Kiki"` (`Ki-ki` no `sanitizeTextForSpeech`) mantendo a grafia `"Kiki"` na interface.

4. **Comportamentos "Humanos", Sono OLED e Reações Físicas Universais:**
   - **Contagem regressiva de sono + apagamento OLED:** `-10s` antes do `standbyTimeoutMs` entra em `tired`, `-5s` faz `yawn` (bocejo), em `0s` entra em `sleeping` (olhos fechados + bolhinha de sono) e **após 30s dormindo** escurece suavemente para **preto 100% OLED** (acordando com qualquer toque).
   - **Acordar tirando o sono:** `tired` (0.4s) → piscada dupla rápida → `happy`.
   - **Reações físicas universais:**
     - Esfregar o dedo ou o mouse bem rápido por mais de 1,2 s, ou chacoalhar o Android com vontade (`devicemotion`, 5 trancos em 1,6 s) → **`dizzy` (`@ @`)**.
     - Carinho e tontura são separados pela **velocidade** (2,4 larguras do rosto por segundo): devagar é carinho, rápido é tontura, e um não conta para o outro.
     - Carinho lento no topo da tela → **`kissy`** (só olhinhos felizes) → mantendo por ~1,5s evolui para **`loving`** (corações vermelhos + `w`).
     - Spam de cutucadas rápidas → **`angry`** (~1,8s mín.) → **`furious`** (~4s mín. + 5 cutucadas) → **`crying`** (olho marejado; carinho acalma imediatamente).
   - **Modo Música (`dancing`):** onda senoidal contínua de dois lóbulos (estilo Arctic Monkeys *AM*) sincronizada com o Spotify em **qualquer aparelho** (PC, celular ou `"Kiki (Mesa)"` via `GET /api/spotify/playback`).
   - **Proteção contra áudio de música:** após comandos de reprodução Spotify, a sessão pula a janela automática de 5s de microfone; ao iniciar conversa com música na `"Kiki (Mesa)"`, o player pausa automaticamente e retoma ao voltar para `standby`; VAD com piso de ruído adaptativo + filtro anti-alucinação Whisper.

5. **PWA Instalável em `/` (mantendo `/voice` como Estúdio Técnico):**
   - `GET /` serve a interface limpa com painel lateral recolhível, `manifest.json`, ícone SVG e *Screen Wake Lock* para uso como aplicativo standalone no Windows (Chrome/Edge PWA) e Android.
