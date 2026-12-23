# ADR #008 — App Desktop Flutuante Redondo no Windows (Electron + Wake-Word Offline + Ponte PC)

**Data:** 2026-12-23  
**Status:** Aprovado (Etapa 6B)

## Contexto

Com o Cérebro da Kiki rodando 24/7 no Cloudflare Workers (`https://kiki.diogosns.workers.dev`, ADR #007), o Didi quer usar a Kiki no Windows como um **aplicativo desktop nativo e redondo**, flutuando no cantinho da tela sem abas nem barra de título do navegador — com ícone ao lado do relógio, opção de iniciar com o Windows, escuta passiva por voz (*"Kiki"* e palavras de parada) e controle local do PC Windows mesmo com o cérebro na nuvem.

## Decisões Arquiteturais

1. **Runtime Desktop — Electron (`desktop/`) em vez de Tauri:**
   - **Motivo:** A máquina Windows do Didi já possui Node.js + npm, mas não possui Rust nem Visual Studio C++ Build Tools (~5 GB de instalação). Electron reutiliza 100% TypeScript/JavaScript, entrega janela transparente redonda madura no Windows 10/11 (`frame: false`, `transparent: true`, `alwaysOnTop`) e evita fricção de compilação nativa.
   - **Trade-off aceito:** Consumo de ~110–140 MB de RAM e executável maior (~80 MB), desprezíveis para uso pessoal em PC moderno.

2. **Interface Carregada Direto da Nuvem (`https://kiki.diogosns.workers.dev`):**
   - O Electron abre diretamente a URL da Kiki na nuvem (configurável via `KIKI_URL` para testes locais), garantindo atualizações automáticas da interface sem recompilar o app.
   - **Modo Compacto Redondo vs Expandido:**
     - Em uso normal, a janela é um círculo compacto (janela de `304×320`, arrastável) mostrando apenas o rosto OLED + GIFs.
     - Ao abrir o menu lateral (ou pelo ícone da bandeja), a janela expande automaticamente para `780×580` (com painel completo de Conversa, Aparência e Conexões) e volta ao círculo compacto ao fechar o menu.
   - **System Tray + Atalho Global (`Alt + K`) + Iniciar com o Windows:**
     - Ícone na bandeja com menu rápido (*Mostrar/Esconder*, *Sempre por cima*, *Expandir/Compactar*, *Chamar Kiki (Alt+K)*, *Iniciar com o Windows*, *Sair*).
     - `Alt + K` ativa ou interrompe a Kiki instantaneamente de qualquer aplicativo ou jogo.

3. **Ponte Segura de Controle do PC via WebSocket (`pc_command` / `pc_command_result`):**
   - Em vez de abrir portas locais ou depender de túnel externo, o app Electron aproveita o túnel WebSocket (`/ws`) já autenticado por PIN com o `KikiBrainDO`.
   - No `hello`, o app anuncia `capabilities: { audio: true, pcControl: true }`.
   - O `KikiBrainDO` mantém uma instância de `RemotePcBridgeProvider` (`PcControlProvider`) que encaminha comandos (`get_volume`, `set_volume`, `adjust_volume`, `restore_volume`, `set_mute`, `media_control`, `open_app`, `close_app`, `quit_kiki`, `lock`, `sleep`, `shutdown`) ao Electron conectado — permitindo controlar o PC tanto pelo app desktop quanto pelo celular Android enquanto o PC estiver ligado.
   - Ações críticas (`close_app`, `quit_kiki`, `lock`, `sleep`, `shutdown`) continuam passando pela confirmação verbal obrigatória do `ConfirmationManager`, e `open_app` usa uma lista segura (*allowlist*) de aplicativos comuns do Windows. `close_app` fecha as janelas como o X faria, sem forçar, para o aplicativo poder pedir para salvar.

4. **Wake-Word Offline ("Kiki") + Palavras de Parada no Desktop:**
   - Como o Electron não possui acesso à API proprietária `webkitSpeechRecognition` do Google Chrome, o app desktop expõe uma ponte `window.kikiDesktop` (via `preload.js` com `contextIsolation: true`) para:
     - Disparo por **motor offline local de palavras-chave (KWS)** — sem custo de API, escutando `"kiki"` em standby e `"pode parar" / "para kiki" / "tá bom" / "chega" / "silêncio" / "beleza" / "entendi"` durante a fala.
     - Disparo instantâneo por **atalho global `Alt + K`** como alternativa silenciosa/imediata.
   - O modelo de voz é servido em `127.0.0.1` sempre nas mesmas portas (`47653` a `47656`). O navegador guarda uma cópia do modelo por endereço, então uma porta sorteada a cada abertura acumulava dezenas de MB por vez.
   - A versão web no Chrome/Edge continua intacta com `webkitSpeechRecognition` e player Spotify embutido `"Kiki (Mesa)"`.

## Consequências

- O código do backend permanece 100% compatível com Cloudflare Workers (zero `child_process` no Worker) e com execução local Node.js.
- Todos os comandos de protocolo novos são validados por Zod em `backend/src/protocol/messages.ts` e cobertos por testes automatizados.
