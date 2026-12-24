# ADR #002 — Cérebro Conversacional (LLM, Personalidade Adaptativa e Memória)

- **Data:** 2026-12-22
- **Status:** Aprovado
- **Etapa:** Etapa 1 — O Cérebro Conversacional

## Contexto
Substituir o stub da Etapa 0 por inteligência real atendendo aos requisitos definidos:
1. Custo zero (planos gratuitos sem cartão de crédito);
2. Resposta rápida e proteção contra filas lentas (timeout curto + fallback automático);
3. Compatibilidade direta com **Cloudflare Workers** (Etapa 6) usando `fetch` nativo;
4. Identidade própria (**Kiki**) com personalidade adaptativa em 5 modos e memória enxuta.

## Decisões

### 1. Provedores de IA e Roteamento (`LLMRouter`)
- **Provedor Principal:** **Groq Cloud API** (tier gratuito, latência sub-segundo, modelo padrão `openai/gpt-oss-120b`).
- **Provedor Reserva (Fallback):** **Google Gemini API** (AI Studio gratuito, modelo padrão `gemini-3.5-flash-lite`).
- **Timeout rígido:** `10s` por provedor (configurável via `.env`). Em caso de timeout, erro `429` ou falha de rede, o `LLMRouter` aciona automaticamente o próximo provedor.
- **Zero SDKs pesados:** ambos os provedores usam `fetch` padrão (Web Standards).

### 2. Identidade: Kiki e os 5 Modos de Personalidade
- **Nome / Palavra-chave:** **Kiki** (feminina; visual do display será definido na Etapa 4).
- **Modos (`personaMode`):**
  1. `playful` *(padrão — Descontraída)*: natural, sem forçar piada em toda frase; faz brincadeiras/jogos de palavras quando surgir brecha. Trava: *"kiki pode ficar de boa"*.
  2. `serious` *(Séria)*: calma, organizada, confiante e objetiva, sem piadas. Trava: *"kiki falando sério agora"*.
  3. `creative` *(Criativa)*: curiosa, energética e colaborativa para ideias/projetos. Trava: *"kiki vamos pensar em uma ideia"* ou *"kiki vamos pensar em um projeto"*.
  4. `focus` *(Foco)*: respostas ultra-diretas em 1 frase curta, só fatos/ações. Trava: *"kiki responde rápido"*.
  5. `chill` *(Tranquila)*: calma, acolhedora e empática, ritmo leve. Trava: *"kiki, modo tranquilo"*.
- **Transição Híbrida:**
  - Mantém o modo atual enquanto o mesmo assunto continuar;
  - Volta automaticamente ao padrão quando o assunto muda (se não estiver travado);
  - Comandos explícitos **travam** o modo durante a conversa atual;
  - Ao entrar em `sleeping`, a trava é solta e o modo retorna para `playful`.
- **Autodescoberta:** a tabela única de modos e comandos é injetada no *system prompt*, garantindo que a Kiki saiba explicar como ativar cada modo se o usuário perguntar.

- **Gênio (`Temper`):** a IA tende a responder com educação mesmo quando é xingada. Por isso a irritação (0 a 3) fica guardada fora dela: insultos e grosserias aumentam, um carinho ou pedido de desculpas zera, e a cada fala ela diminui. O nível entra no *system prompt* com respostas de exemplo sorteadas, para não repetir sempre as mesmas, e também muda a despedida de quem é mandada descansar no meio da briga.

### 3. Memória
- **Curto prazo:** janela deslizante fixa das **últimas 10 mensagens** (~350–500 tokens), **mantida mesmo após dormir e acordar** para continuidade natural caso o usuário esqueça de perguntar algo.
- **Limpeza manual:** comandos *"kiki apagar"*, *"kiki esquecer isso"* ou *"kiki nova conversa"* limpam o histórico recente imediatamente.
- **Perfil fixo (`backend/data/profile.json`):** fatos permanentes sobre o usuário (nome, apelido **Didi**, idioma, interesses e preferências de comunicação).

### 4. Contrato & Validação
- Toda resposta da IA é solicitada em JSON estruturado `{ text, mood, mode }` e validada com **Zod** (com fallback seguro caso o modelo fuja do JSON).
- O protocolo WebSocket passa a incluir opcionalmente `mode` e `modeLocked` nos eventos `state` e `assistant_text` para visibilidade no CLI e no futuro simulador.
