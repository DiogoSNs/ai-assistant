# Contrato de Comunicação — Corpo ↔ Cérebro (v1)

Este documento define o protocolo WebSocket entre qualquer **Corpo** (simulador web no PC ou futuro hardware ESP32-S3) e o **Cérebro** (backend).

- **Endpoint HTTP de saúde:** `GET /health`
- **Endpoint WebSocket:** `GET /ws`
- **Formato:**
  - **Mensagens de texto (JSON):** controle, ciclo de vida, texto, emoções e atividades.
  - **Frames binários:** reservados para streaming de áudio (Etapa 2+).

---

## 1. Domínios do Contrato

### Estados (`state`)
| Estado | Descrição |
| :--- | :--- |
| `sleeping` | Modo soneca / economia de bateria. Só acorda via evento `wake` (toque/botão). |
| `standby` | Acordado e ativo na mesa, ouvindo localmente apenas a palavra-chave. |
| `listening` | Captando comando ou fala do usuário (via palavra-chave ou janela de continuação de ~5s). |
| `thinking` | Processando na IA ou executando ferramenta (pode carregar `activity`). |
| `speaking` | Reproduzindo resposta ao usuário (aceita `interrupt` / *barge-in*). |
| `error` | Falha temporária; retorna automaticamente para `standby`. |

### Atividades (`activity` — opcional em `thinking`)
`searching_web` | `checking_weather` | `setting_timer` | `reading_email` | `checking_calendar` | `checking_tasks` | `controlling_music` | `smart_home`

### Humores (`mood`)
`neutral` | `happy` | `curious` | `focused` | `surprised` | `confused` | `sad` | `tired`

---

## 2. Mensagens: Cliente → Servidor

Todas as mensagens JSON devem conter `type`.

| `type` | Campos | Efeito |
| :--- | :--- | :--- |
| `hello` | `deviceId: string`, `clientType: "simulator" \| "esp32" \| "cli"`, `protocolVersion: 1`, `capabilities?: { audio?: boolean, pcControl?: boolean, alwaysStandby?: boolean, lightControl?: boolean }` | Registra a sessão e devolve `welcome` com o estado atual, tempos configurados e vozes disponíveis. |
| `ping` | `ts?: number` | Mantém conexão ativa; servidor responde `pong`. |
| `wake` | — | Acorda o assistente de `sleeping` para `standby`. |
| `sleep` | `reason?: "user_command" \| "idle_timeout" \| "manual"` | Coloca o assistente em `sleeping`. |
| `wake_word` | `keyword?: string` | Sinaliza detecção da palavra-chave em `standby` → transita para `listening`. Com `keyword: "kiki"`, se outro aparelho já estiver conversando, devolve `state` em `standby` com `reason: "answered_elsewhere"`. |
| `speech_start` | — | Sinaliza que o usuário começou a falar durante `listening` (cancela o timer de 5s para não cortar frases longas). |
| `listen_stop` | `reason?: "speech_end" \| "follow_up_timeout" \| "manual"` | Encerra escuta (`follow_up_timeout` volta para `standby`). |
| `user_text` | `text: string`, `speaker?: "owner" \| "other" \| "unsure"` | Envia entrada textual (usado nos testes, CLI, fallback ou frase completa capturada com wake word). Sem `speaker`, presume o dono. |
| `user_audio` | `audioBase64: string`, `mimeType: string`, `voiceCheck?: number` | Envia áudio gravado da fala do usuário para transcrição STT no backend. Com `voiceCheck`, o servidor espera a mensagem `speaker` de mesmo número por até 1,5 s depois da transcrição. |
| `speaker` | `voiceCheck: number`, `who: "owner" \| "other" \| "unsure"` | Resultado da conferência de voz feita no aparelho. Só com `owner` a Kiki usa o apelido do dono. |
| `voice_id_status` | `taught: boolean` | Diz se o aparelho já conhece a voz do dono. Sem isso, o modo segurança não pode ser ligado. |
| `set_voice_mode` | `mode: "off" \| "recognize" \| "owner_only"`, `pin?: string` | Troca o uso da voz neste aparelho. Sair de `owner_only` exige o PIN. A resposta é `voice_mode`. |
| `playback_end` | — | Notifica que o áudio da resposta terminou de tocar, iniciando a janela real de 5s em `listening`. |
| `set_voice` | `voice: string` | Altera a voz TTS ativa da sessão em tempo real. |
| `set_location` | `latitude: number`, `longitude: number`, `city?: string` | Atualiza a localização atual da sessão para previsão do tempo e contexto local. |
| `interrupt` | — | Interrompe `speaking` (*barge-in*) e volta para `listening`. |
| `light_command_result` | `requestId: string`, `ok: boolean`, `error?: string` | Resposta do app Android a `light_command`. `ok` indica que a lâmpada confirmou o comando. |

---

## 3. Mensagens: Servidor → Cliente

| `type` | Campos | Significado |
| :--- | :--- | :--- |
| `welcome` | `sessionId`, `protocolVersion`, `state`, `mood`, `voice`, `availableVoices`, `voiceMode`, `config: { followUpWindowMs, standbyTimeoutMs }` | Confirma handshake e informa tempos e vozes da sessão. |
| `pong` | `ts?: number`, `serverTs: number` | Resposta ao `ping`. |
| `state` | `state`, `mood`, `mode?`, `modeLocked?`, `activity?`, `followUp?: boolean`, `reason?` | Notifica mudança de estado, humor, modo ou atividade da carinha. |
| `transcript` | `text: string` | Retorna a transcrição STT do áudio enviado pelo usuário. |
| `assistant_text` | `text: string`, `mood`, `mode?`, `modeLocked?`, `activity?` | Resposta textual do assistente (com emoção e modo associados). |
| `assistant_audio` | `audioBase64: string`, `mimeType: string`, `voice: string` | Áudio sintetizado (TTS) da resposta para reprodução no dispositivo. |
| `light_command` | `requestId: string`, `on: boolean` | Pede ao cliente com `lightControl` para ligar ou desligar a luz do quarto por Bluetooth. |
| `ui_config` | `frameMode?`, `visualMode?`, `subtitles?: boolean`, `talkButton?: boolean` | Muda a aparência a pedido do usuário. `talkButton` mostra ou esconde o botão de microfone do celular. |
| `voice_mode` | `mode: "off" \| "recognize" \| "owner_only"`, `error?: string` | Uso da voz neste aparelho depois de uma troca. Com `error`, a troca não valeu (PIN errado, voz ainda não ensinada). |
| `error` | `code: string`, `message: string` | Erro estruturado (ex.: `INVALID_MESSAGE`, `INVALID_TRANSITION`, `STT_ERROR`, `TTS_ERROR`). |

---

## 4. Transições Principais

```text
sleeping  --(wake)-->        standby
standby   --(wake_word)-->   listening
standby   --(sleep)-->       sleeping
listening --(user_text)-->   thinking --> speaking --> listening (followUp: true, 5s)
listening --(follow_up_timeout)--> standby
speaking  --(interrupt)-->   listening
qualquer  --(sleep)-->       sleeping
```
