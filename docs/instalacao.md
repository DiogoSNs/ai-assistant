# Instalação e uso

Tudo o que é preciso para rodar a Kiki no computador, na nuvem, no Windows e no Android. A apresentação do projeto está no [README](../README.md).

- [Servidor local](#servidor-local)
- [Nuvem (Cloudflare)](#nuvem-cloudflare)
- [App para Windows](#app-para-windows)
- [App para Android](#app-para-android)
- [Pelo navegador (PWA)](#pelo-navegador-pwa)
- [GIFs opcionais em repouso](#gifs-opcionais-em-repouso)

## Servidor local

### Pré-requisitos
- Node.js 22+
- Chaves de API em `backend/.env` (use `backend/.env.example` como referência)

```bash
cd backend
npm install
npm run setup:voice  # opcional: motor que reconhece a sua voz (15 MB)
npm run dev
```

- **Corpo Virtual (principal):** `http://localhost:3001/`
- **Estúdio Técnico / OAuth:** `http://localhost:3001/voice`

O servidor local atende só este computador. Para abrir na rede de casa, defina `HOST=0.0.0.0` e um `KIKI_ACCESS_PIN` no `.env` (sem o PIN ele se recusa a iniciar).

### Testes
```bash
cd backend
npm run typecheck
npm test
```

## Nuvem (Cloudflare)

O mesmo código roda em um Cloudflare Worker, com os dados em um Durable Object com SQLite, no plano gratuito.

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

## App para Windows

Janela redonda flutuante que usa a Kiki da nuvem, escuta a palavra "Kiki" sem internet e controla o PC.

```bash
cd desktop
npm install
npm run setup:model  # baixa o modelo offline da palavra "Kiki"
npm start            # abre a Kiki
npm run shortcut     # cria o atalho
```

`Alt + K` chama ou interrompe a Kiki de qualquer programa. Para testar com o servidor local, defina `KIKI_URL=http://localhost:3001`.

## App para Android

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

Na primeira abertura o app pede microfone, notificações, "aparecer sobre outros apps" e uso da bateria sem restrição. Enquanto ele escuta, uma notificação fixa fica visível, com o botão **Parar de ouvir**. Para encerrar tudo, use **Fechar a Kiki**, no fim do painel: ela só volta a ouvir quando o app for aberto. Depois de reiniciar o celular ou atualizar o app, ela aparece por um instante, volta a ouvir e se recolhe; em aparelhos realme e parecidos, isso exige liberar a **Inicialização automática** do app nos ajustes do celular. O reconhecimento é feito no próprio celular, sem internet. Detalhes no [ADR 009](adrs/009-escuta-no-celular.md).

Dá para fazer o pedido junto com o nome ("Kiki, que horas são?"). Se o celular e o PC ouvirem ao mesmo tempo, só o primeiro responde. Em **Aparência**, dá para esconder o **Botão de microfone** (a conversa fica só por voz) e manter a **Tela sempre ligada**; as escolhas ficam guardadas.

### Luz do quarto por Bluetooth

O app liga e desliga lâmpadas Tuya que só funcionam por Bluetooth, sem abrir o app da Tuya. O pedido pode ser feito no celular ou no PC, mas o app da Kiki precisa estar **aberto no celular**, perto da lâmpada. Se a tela estiver apagada, ela acende para cumprir o pedido e apaga logo depois. Brilho e cor ainda não são controlados.

Os sinais são captados do botão ligar/desligar do app da Tuya e ficam só em `android/local.properties`, que não vai para o Git:

```properties
luz.ligar=<26 bytes em hexadecimal>
luz.desligar=<26 bytes em hexadecimal>
```

Sem essas linhas o app funciona normalmente, só não controla a luz. Detalhes no [ADR 005](adrs/005-casa-inteligente.md).

O app é assinado com a chave de testes deste computador (`~/.android/debug.keystore`). Ao instalar por outro PC, desinstale o app antes.

## Pelo navegador (PWA)

A interface em `/` já inclui `manifest.json`, ícone SVG e *Screen Wake Lock*:

1. **Windows (Chrome / Edge):**
   - Abra `http://localhost:3001/` → menu (`⋮` no Chrome ou `⋯` no Edge) → **Instalar página como aplicativo** (ou **Aplicativos → Instalar este site como um aplicativo**).
   - A Kiki passa a abrir em uma **janela própria de aplicativo**, sem abas nem barra de endereço.
   - *(Dica)* Com o **Microsoft PowerToys** instalado, pressione **`Win + Ctrl + T`** na janela da Kiki para fixá-la **sempre por cima** em um cantinho da tela.
2. **Android:**
   - Abra no Chrome → menu `⋮` → **Adicionar à tela inicial** para usar em tela cheia como companheira de mesa (a tela não apaga enquanto ela estiver acordada).

## GIFs opcionais em repouso

Para manter este repositório leve e respeitar integralmente os direitos autorais de terceiros, **nenhum GIF de terceiros é versionado neste repositório** (`backend/data/mochi-gifs/` está no `.gitignore`).

Se você quiser ativar animações GIF extras em `standby` localmente (para uso pessoal):
1. Crie a pasta `backend/data/mochi-gifs/`.
2. Adicione seus arquivos `.gif` lá dentro (o backend detecta e organiza automaticamente em escalas emocionais via `GET /api/mochi-gifs`).
3. Sem essa pasta, a Kiki opera 100% com o motor vetorial 60 FPS nativo.
