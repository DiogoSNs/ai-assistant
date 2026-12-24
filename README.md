# Kiki — AI Desk Companion

**Kiki** é uma assistente pessoal de voz e companheira virtual de mesa, construída com arquitetura desacoplada entre **Cérebro** (TypeScript + Hono + Zod + WebSocket, baseado em Web Standards pronto para Cloudflare Workers) e **Corpo** (Corpo Virtual OLED 60 FPS instalável como PWA no PC/Android e futuro hardware ESP32-S3 com tela redonda).

---

## Principais Recursos

### Cérebro & Personalidade Adaptativa
- **Roteador resiliente de LLMs:** Groq (`openai/gpt-oss-120b` com `reasoning_effort: "low"` e retentativa inteligente) com fallback automático para Google Gemini (`gemini-3.5-flash-lite`) e timeout curto.
- **5 modos adaptativos de personalidade:** *Descontraída* (padrão), *Séria*, *Criativa*, *Foco* e *Tranquila* — com troca automática pelo contexto ou trava manual por comando de voz.
- **Gênio próprio:** devolve o tom de quem fala com ela. Xingada, responde à altura, guarda a irritação por alguns turnos e amolece com um pedido de desculpas.
- **Memória deslizante + memória de longo prazo:** histórico recente das 10 últimas mensagens (preservado entre sonecas) + notas/preferências persistentes locais.
- **Expressividade facial guiada por escalas emocionais:** 19 humores no protocolo (`neutral`, `happy`, `laughing`, `loving`, `kissy`, `cool`, `curious`, `focused`, `surprised`, `shocked`, `confused`, `embarrassed`, `silly`, `winking`, `sad`, `crying`, `angry`, `furious`, `tired`) com acompanhamento do último humor usado (`lastMood`).

### Pipeline de Voz Natural
- **STT (Ouvido):** Groq Whisper (`whisper-large-v3-turbo`) com filtro anti-alucinação de música/ruído ambiente.
- **TTS (Voz):** Google Cloud Text-to-Speech Chirp 3: HD (`Sulafat`) com sanitização automática de emojis/markdown, pronúncia ajustada de `"Kiki"` (`Ki-ki`), e **trava rígida de segurança mensal persistida em disco** abaixo do free tier gratuito.
- **Áudio firme e proteção contra música:** reprodução via Web Audio API (`decodeAudioData` + `AudioBufferSourceNode` + `GainNode`), VAD com piso de ruído adaptativo, pausa automática do player `"Kiki (Mesa)"` durante a conversa e liberação imediata do microfone ao entrar em `thinking`/`speaking`.

### Ferramentas & Integrações
- **Dia a dia:** data/hora, clima (Open-Meteo + GPS opcional), busca na web (Tavily com fallback para Gemini Grounding), timers proativos com alerta visual e controle de volume da voz da Kiki.
- **Google Multi-Contas (OAuth 2.0):** Google Calendar, Gmail (somente leitura) e Google Tasks simultaneamente em múltiplas contas.
- **Spotify Premium:** busca/reprodução, controle de faixas/volume/playlists, seletor inteligente de dispositivos (PC/notebook, celular, TV) e player embutido `"Kiki (Mesa)"` via Web Playback SDK.
- **Casa Inteligente & Controle do PC:** integração com Home Assistant (REST API), ponte Webhook (ex.: Android/MacroDroid), luz do quarto por Bluetooth através do app Android, simulador *Virtual Home* (5 cenas) no servidor local, controle de volume/mídia/apps no Windows e confirmação de segurança para ações críticas.

### Corpo Virtual OLED 60 FPS & PWA (`GET /`)
- **Motor Vetorial 60 FPS (`backend/public/kiki-face.js`):** 23 expressões autorais com física de molas (*Hooke's Law*), perspectiva 3D esférica, boca sincronizada à faixa vocal real (`AnalyserNode`), moldura redonda estilo ESP32 como padrão, onda sonora estilo Arctic Monkeys *AM* (`dancing`) sincronizada com Spotify em qualquer aparelho, e apagamento suave para preto 100% OLED após 30s dormindo.
- **Reações físicas universais:** sacudir mouse/celular → `dizzy` (`@ @`); cafuné suave no topo → `kissy` → `loving`; spam de cutucadas → `angry` → `furious` → `crying`.
- **Suporte opcional a GIFs locais em `standby`:** escalas por toque e reações ociosas usando arquivos locais colocados pelo usuário em `backend/data/mochi-gifs/` (pasta ignorada pelo Git; o motor vetorial 60 FPS funciona 100% sozinho sem depender de GIFs externos).
- **Estúdio Técnico em `/voice`:** painel completo para depuração de voz, OAuth Google/Spotify, Casa Inteligente e logs WebSocket.

### Deploy na Nuvem 24/7 (Cloudflare Workers — Etapa 6A)
- **Worker único + SQLite Durable Object (`KikiBrainDO`):** todo o cérebro, WebSocket (`/ws`), Static Assets (`/` e `/voice`), tokens OAuth, cota de TTS, notas de memória e GIFs privados opcionais rodam 24/7 na borda da Cloudflare no plano gratuito.
- **Proteção por PIN (`KIKI_ACCESS_PIN`):** tela OLED de desbloqueio com comparação em tempo constante (Web Crypto SHA-256) e cookie `HttpOnly; SameSite=Lax; Secure` de 90 dias.
- **PIN obrigatório:** sem o segredo `KIKI_ACCESS_PIN`, a versão publicada responde 503 e não abre para ninguém. Confira com `npx wrangler secret list` e configure com `npx wrangler secret put KIKI_ACCESS_PIN`. Cinco PINs errados bloqueiam novas tentativas por 15 minutos.
- **Chave do cookie obrigatória:** o cookie é assinado com o segredo `KIKI_SESSION_SECRET`, porque um cookie feito só do PIN poderia ser calculado por qualquer pessoa. Gere e configure com `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | npx wrangler secret put KIKI_SESSION_SECRET`. Trocar a chave ou o PIN desconecta todos os aparelhos.
- **Comandos úteis:**
```bash
cd backend
npm run cf:types   # regenera worker-configuration.d.ts
npm run cf:deploy  # publica no Cloudflare Workers
```
- **Copiar os dados deste computador para a nuvem:** `scripts/sync-cloud.mjs` envia só o que ainda não existe lá. Com `--forcar`, os dados do computador substituem os da nuvem.

---

## Como Rodar Localmente

### Pré-requisitos
- Node.js 22+
- Chaves de API em `backend/.env` (use `backend/.env.example` como referência)

```bash
cd backend
npm install
npm run dev
```

- **Corpo Virtual (principal):** `http://localhost:3001/`
- **Estúdio Técnico / OAuth:** `http://localhost:3001/voice`

O servidor local atende só este computador. Para abrir na rede de casa, defina `HOST=0.0.0.0` e um `KIKI_ACCESS_PIN` no `.env` (sem o PIN ele se recusa a iniciar).

### Testes e Verificação de Tipos
```bash
cd backend
npm run typecheck
npm test
```

---

## App de Mesa no Windows (`desktop/`)

Janela redonda flutuante que usa a Kiki da nuvem, escuta a palavra "Kiki" sem internet e controla o PC.

```bash
cd desktop
npm install
npm run setup:model  # baixa o modelo offline da palavra "Kiki"
npm start            # abre a Kiki
npm run shortcut     # cria o atalho
```

`Alt + K` chama ou interrompe a Kiki de qualquer programa. Para testar com o servidor local, defina `KIKI_URL=http://localhost:3001`.

---

## App Android (`android/`)

App em Kotlin que abre a Kiki da nuvem em tela cheia, com microfone, som e aviso de falta de internet. Ela ouve "Kiki" mesmo com a **tela apagada**, acende a tela e já começa a escutar; o botão de microfone continua como opção. Funciona do Android 13 em diante.

- **Pré-requisitos:** Java 21, ferramentas do Android (SDK) e a **Depuração USB** ligada no celular.
- Crie `android/local.properties` com o caminho do SDK, por exemplo `sdk.dir=C\:/Users/voce/AppData/Local/Android/Sdk`.
- Baixe o modelo de voz, o mesmo do app do PC: `npm install` e `npm run setup:model` dentro de `desktop/`.

```bash
cd android
./gradlew installRelease                                    # monta e instala pelo cabo
./gradlew installDebug -PkikiUrl=http://localhost:3001      # testa com o servidor do PC
adb reverse tcp:3001 tcp:3001                               # deixa o celular enxergar o PC
```

### Ouvir "Kiki" com a tela apagada

Na primeira abertura o app pede microfone, notificações, "aparecer sobre outros apps" e uso da bateria sem restrição. Enquanto ele escuta, uma notificação fixa fica visível, com o botão **Parar de ouvir**. Para encerrar tudo, use **Fechar a Kiki**, no fim do painel: ela só volta a ouvir quando o app for aberto. Depois de reiniciar o celular ou atualizar o app, ela aparece por um instante, volta a ouvir e se recolhe; em aparelhos realme e parecidos, isso exige liberar a **Inicialização automática** do app nos ajustes do celular. O reconhecimento é feito no próprio celular, sem internet. Detalhes no [ADR 009](docs/adrs/009-escuta-no-celular.md).

Dá para fazer o pedido junto com o nome ("Kiki, que horas são?"). Se o celular e o PC ouvirem ao mesmo tempo, só o primeiro responde. Em **Aparência**, dá para esconder o **Botão de microfone** (a conversa fica só por voz) e manter a **Tela sempre ligada**; as escolhas ficam guardadas.

### Luz do quarto por Bluetooth

O app liga e desliga lâmpadas Tuya que só funcionam por Bluetooth, sem abrir o app da Tuya. O pedido pode ser feito no celular ou no PC, mas o app da Kiki precisa estar **aberto no celular**, perto da lâmpada. Se a tela estiver apagada, ela acende para cumprir o pedido e apaga logo depois. Brilho e cor ainda não são controlados.

Os sinais são captados do botão ligar/desligar do app da Tuya e ficam só em `android/local.properties`, que não vai para o Git:

```properties
luz.ligar=<26 bytes em hexadecimal>
luz.desligar=<26 bytes em hexadecimal>
```

Sem essas linhas o app funciona normalmente, só não controla a luz. Detalhes no [ADR 005](docs/adrs/005-casa-inteligente.md).

O app é assinado com a chave de testes deste computador (`~/.android/debug.keystore`). Ao instalar por outro PC, desinstale o app antes.

---

## Instalar a Kiki como Aplicativo no PC ou Android (PWA)

A interface em `/` já inclui `manifest.json`, ícone SVG e *Screen Wake Lock*:

1. **Windows (Chrome / Edge):**
   - Abra `http://localhost:3001/` → menu (`⋮` no Chrome ou `⋯` no Edge) → **Instalar página como aplicativo** (ou **Aplicativos → Instalar este site como um aplicativo**).
   - A Kiki passa a abrir em uma **janela própria de aplicativo**, sem abas nem barra de endereço.
   - *(Dica)* Com o **Microsoft PowerToys** instalado, pressione **`Win + Ctrl + T`** na janela da Kiki para fixá-la **sempre por cima** em um cantinho da tela.
2. **Android:**
   - Abra no Chrome → menu `⋮` → **Adicionar à tela inicial** para usar em tela cheia como companheira de mesa (a tela não apaga enquanto ela estiver acordada).

---

## GIFs Opcionais de Standby (Uso Pessoal)

Para manter este repositório leve e respeitar integralmente os direitos autorais de terceiros, **nenhum GIF de terceiros é versionado neste repositório** (`backend/data/mochi-gifs/` está no `.gitignore`).

Se você quiser ativar animações GIF extras em `standby` localmente (para uso pessoal):
1. Crie a pasta `backend/data/mochi-gifs/`.
2. Adicione seus arquivos `.gif` lá dentro (o backend detecta e organiza automaticamente em escalas emocionais via `GET /api/mochi-gifs`).
3. Sem essa pasta, a Kiki opera 100% com o motor vetorial 60 FPS nativo.

---

## Créditos & Inspirações Visuais

O motor vetorial 60 FPS da Kiki foi escrito do zero em Canvas 2D, com inspiração estética em projetos incríveis da comunidade de *desk companions*:
- **[Contraill/mochi](https://github.com/Contraill/mochi)** — referência para o sistema de escalas de reações em `standby` e estética OLED *squircle*. *(Nota de licença: o código do `Contraill/mochi` é MIT, mas os GIFs originais de rostos da pasta `Faces/` pertencem à marca **Dasai** para uso estritamente pessoal e, por isso, não são redistribuídos aqui.)*
- **`summerr.exe`** — inspiração para a física elástica de molas, perspectiva 3D esférica dos olhos e reação de tontura ao sacudir.
- **`txp666/otto-emoji-gif-component`** — inspiração para expressões minimalistas em alto contraste.

---

## Documentação & ADRs

- [Contrato de Comunicação WebSocket (v1)](docs/protocol.md)
- [ADR #001 — Fundação, Stack e Contrato](docs/adrs/001-fundacao.md)
- [ADR #002 — Cérebro Conversacional e Personalidade Adaptativa](docs/adrs/002-cerebro-llm.md)
- [ADR #003 — Pipeline de Voz (STT + TTS)](docs/adrs/003-pipeline-voz.md)
- [ADR #004 — Motor de Ferramentas e Integrações](docs/adrs/004-ferramentas.md)
- [ADR #005 — Casa Inteligente e Controle do PC](docs/adrs/005-casa-inteligente.md)
- [ADR #006 — O Corpo Virtual da Kiki (Motor Vetorial 60 FPS + PWA)](docs/adrs/006-corpo-virtual.md)
- [ADR #007 — Nuvem 24/7 no Cloudflare Workers + SQLite Durable Object](docs/adrs/007-nuvem-cloudflare.md)
- [ADR #008 — App Desktop Redondo no Windows (Electron)](docs/adrs/008-app-desktop-windows.md)
- [ADR #009 — Escuta de "Kiki" no Celular, com a Tela Apagada](docs/adrs/009-escuta-no-celular.md)
