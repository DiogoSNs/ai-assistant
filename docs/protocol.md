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
`searching_web` | `reading_email` | `checking_calendar` | `smart_home`

### Humores (`mood`)
`neutral` | `happy` | `curious` | `focused` | `surprised` | `confused` | `sad` | `tired`

---

## 2. Mensagens: Cliente → Servidor

Todas as mensagens JSON devem conter `type`.

| `type` | Campos | Efeito |
| :--- | :--- | :--- |
| `hello` | `deviceId: string`, `clientType: "simulator" \| "esp32" \| "cli"`, `protocolVersion: 1` | Registra a sessão e devolve `welcome` com o estado atual e tempos configurados. |
| `ping` | `ts?: number` | Mantém conexão ativa; servidor responde `pong`. |
| `wake` | — | Acorda o assistente de `sleeping` para `standby`. |
| `sleep` | `reason?: "user_command" \| "idle_timeout" \| "manual"` | Coloca o assistente em `sleeping`. |
| `wake_word` | `keyword?: string` | Sinaliza detecção da palavra-chave em `standby` → transita para `listening`. |
| `listen_stop` | `reason?: "speech_end" \| "follow_up_timeout" \| "manual"` | Encerra escuta (`follow_up_timeout` volta para `standby`). |
| `user_text` | `text: string` | Envia entrada textual (usado nos testes, Etapa 1 e fallback de texto). |
| `interrupt` | — | Interrompe `speaking` (*barge-in*) e volta para `listening`. |

---

## 3. Mensagens: Servidor → Cliente

| `type` | Campos | Significado |
| :--- | :--- | :--- |
| `welcome` | `sessionId`, `protocolVersion`, `state`, `mood`, `config: { followUpWindowMs, standbyTimeoutMs }` | Confirma handshake e informa tempos da sessão. |
| `pong` | `ts?: number`, `serverTs: number` | Resposta ao `ping`. |
| `state` | `state`, `mood`, `activity?`, `followUp?: boolean`, `reason?` | Notifica mudança de estado, humor ou atividade da carinha. |
| `assistant_text` | `text: string`, `mood`, `activity?` | Resposta textual do assistente (com emoção associada). |
| `error` | `code: string`, `message: string` | Erro estruturado (ex.: `INVALID_MESSAGE`, `INVALID_TRANSITION`). |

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
