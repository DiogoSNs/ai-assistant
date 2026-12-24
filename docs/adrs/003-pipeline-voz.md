# ADR #003 — Pipeline de Voz (STT, TTS Feminino pt-BR e Fluxo Completo)

- **Data:** 2026-12-22
- **Status:** Aprovado
- **Etapa:** Etapa 2 — Pipeline de Voz (Ouvir e Falar)

## Contexto
Transformar a Kiki em uma assistente conversacional 100% por voz no PC antes de avançar para ferramentas (Etapa 3) e carinha animada (Etapa 4), mantendo:
1. Custo zero (planos gratuitos);
2. Economia de cota de API em `standby` (só envia áudio para a nuvem após a palavra-chave `"Kiki"` ou na janela de continuação de 5s);
3. Arquitetura desacoplada (`STTProvider` e `TTSProvider`) pronta para nuvem e futuro ESP32-S3.

## Decisões

### 1. Ouvir (STT): Escuta Passiva Local + Groq `whisper-large-v3-turbo`
- **Em `standby`:** no cliente web local, a Web Speech API monitora passivamente apenas a palavra-chave `"Kiki"` (custo zero de API). No futuro ESP32, essa função será substituída pelo `ESP-SR` no chip.
- **Em `listening` (comando real / janela de 5s / botão Debug):** o cliente grava o áudio do microfone com detecção automática de silêncio (VAD por nível RMS via Web Audio API) e envia o clipe para o backend.
- **Backend STT:** `GroqSttProvider` chama `whisper-large-v3-turbo` via `fetch` + `FormData` nativos (Web Standards, compatível com Cloudflare Workers), com `language: "pt"`.
- **Reservas gratuitas (dezembro de 2026):** a Groq limita cada modelo a 100 falas por dia. Quando a cota acaba, `sttChain.ts` passa para `whisper-large-v3` (cota própria) e depois para o Gemini, e volta sozinho quando ela renova. O Gemini precisa dizer primeiro se há fala: sem isso, inventava uma frase ao ouvir silêncio.

### 2. Falar (TTS): Google Cloud Text-to-Speech (`pt-BR-Chirp3-HD-Sulafat`) + Trava Mensal + Fallback
- **Spikes técnicos validados:**
  1. O endpoint não-oficial do Microsoft Edge (`speech.platform.bing.com`) rejeitou conexões com `ECONNRESET`;
  2. O Gemini TTS gratuito no AI Studio apresentou limite de apenas **10 requisições/dia por modelo**;
  3. O **Google Cloud Text-to-Speech (Chirp 3: HD)** oferece **1.000.000 de caracteres/mês gratuitos**, timbre 100% consistente, retorno em **MP3 leve (~25 KB)** e `fetch` puro (zero dependências externas, 100% compatível com Cloudflare Workers e ESP32-S3).
- **Voz oficial da Kiki:** `pt-BR-Chirp3-HD-Sulafat` (escolhida em testes ao vivo pela naturalidade e equilíbrio entre os modos Descontraída e Séria).
- **Cadência adaptada aos 5 modos:** variação sutil de `speakingRate` conforme o modo ativo (`playful: 1.04`, `serious: 1.00`, `creative: 1.06`, `focus: 1.15`, `chill: 0.92`).
- **Trava de segurança:** limite rígido no código (`TTS_MAX_MONTHLY_CHARS`, padrão `450.000` no PC e `450.000` na nuvem, que contam separados) bem abaixo do 1 milhão gratuito + alerta de orçamento no Google Cloud Console.
- **Fallback automático:** `GeminiTtsProvider` (caso `GOOGLE_CLOUD_TTS_API_KEY` não esteja configurada) e `speechSynthesis` nativo do navegador no painel web.

### 3. Sincronização Real da Janela de 5 Segundos (`playback_end`) e *Barge-in*
- Clientes com `capabilities.audio = true` recebem `assistant_audio` (MP3) e permanecem em `speaking` até o áudio terminar de tocar no alto-falante.
- Ao terminar a reprodução, o cliente envia `playback_end` → o servidor só então inicia o cronômetro da **janela de 5 segundos** em `listening (followUp: true)`.
- Se o usuário interromper durante `speaking` (`interrupt`), o áudio para imediatamente e a sessão volta para `listening`.

### 4. Ambiente de Teste Local (Sem Instalar Drivers no Windows)
- O próprio backend serve uma página mínima local em `GET /voice` com o fluxo completo: `sleeping` → botão "Acordar (Toque)" → `standby` (escuta passiva de `"Kiki"`) → botão "Falar agora (Debug)" → VAD → Whisper → LLM → Edge TTS → janela de 5s → *"pode descansar"*.
- A interface visual da carinha animada permanece reservada para a Etapa 4.
