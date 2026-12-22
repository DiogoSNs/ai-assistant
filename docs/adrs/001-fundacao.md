# ADR #001 — Fundação, Stack e Contrato de Comunicação

- **Data:** 2026-12-22
- **Status:** Aprovado
- **Etapa:** Etapa 0 — Fundação, Arquitetura e Contrato

## Contexto
Queremos construir um assistente pessoal estilo *AI desk companion* que:
1. Seja desenvolvido e simulado 100% no PC antes da compra de hardware;
2. Rode o "Cérebro" (backend) **24/7 na nuvem de forma gratuita**, sem precisar manter o PC ligado;
3. No futuro, se conecte a um dispositivo físico baseado em **ESP32-S3** (com tela animada, microfone, alto-falante, bateria e toque para acordar).

## Decisões

### 1. Stack do Backend: TypeScript + Hono + Zod
- **Linguagem:** TypeScript (Node.js v22 localmente).
- **Framework:** **Hono** — leve, baseado em Web Standards, roda de forma consistente tanto no Node.js local quanto em **Cloudflare Workers** (nuvem 24/7 sem *cold start* na Etapa 6).
- **Validação de Contrato:** **Zod** — garante validação em tempo de execução e tipagem estática a partir de uma única fonte de verdade.

### 2. Protocolo de Comunicação: Contrato Próprio Enxuto via WebSocket
- Canal bidirecional via **WebSocket**:
  - **JSON** para eventos de controle, ciclo de vida, texto, atividades e emoções;
  - **Frames binários** reservados para streaming de áudio (a partir da Etapa 2).
- **Independência de hardware (*Ports & Adapters*):** o núcleo do Cérebro nunca depende de um firmware específico. Caso optemos por usar um firmware pronto (como o *XiaoZhi*) na Etapa 7, bastará adicionar um adaptador leve na borda (< 0,1 ms de latência).

### 3. Ciclo de Vida, Estados, Atividades e Humores
Separação em 3 dimensões ortogonais:
- **Estado (`state`):** `sleeping`, `standby`, `listening`, `thinking`, `speaking`, `error`.
- **Atividade opcional (`activity`):** `searching_web`, `reading_email`, `checking_calendar`, `smart_home`.
- **Humor (`mood`):** `neutral`, `happy`, `curious`, `focused`, `surprised`, `confused`, `sad`, `tired`.

### 4. Fluxo Natural de Conversa e Economia de Bateria
1. O dispositivo inicia em `sleeping` (modo economia).
2. Um toque/botão (`wake`) acorda o dispositivo para `standby` (vivo na mesa, ouvindo localmente apenas a palavra-chave).
3. Ao detectar a palavra-chave (`wake_word`), entra em `listening` → `thinking` → `speaking`.
4. Ao terminar de falar (`speaking`), abre uma **janela de continuação configurável (~5 segundos)** em `listening` (`followUp: true`), permitindo continuar a conversa sem repetir a palavra-chave.
5. Se ninguém falar na janela de 5s, volta para `standby`; após tempo ocioso em `standby` (ou comando explícito de descanso como *"pode descansar"*), retorna para `sleeping`.

## Consequências
- **Positivas:** deploy futuro em Cloudflare Workers facilitado, zero acoplamento a fornecedores/firmwares, fluxo conversacional natural e economia real de bateria e cotas de API.
- **Trade-offs:** caso no futuro queiramos rodar motores pesados de áudio 100% locais (ex.: Whisper/Kokoro sem API), eles rodarão como serviços externos/Docker separados do backend TypeScript.
