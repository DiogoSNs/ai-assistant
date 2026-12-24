# ADR #004 — Os "Braços" da Kiki (Motor de Ferramentas / Tool Calling)

- **Data:** 2026-12-22
- **Status:** Aprovado
- **Etapa:** Etapa 3 — Ferramentas Pessoais (dividida em Blocos 3A, 3B e 3C)

## Contexto
Dar à Kiki acesso ao mundo em tempo real e às contas pessoais do Didi mantendo:
1. Custo zero (APIs gratuitas) e compatibilidade com **Cloudflare Workers** (`fetch` puro);
2. Arquitetura extensível (`ToolRegistry`) pronta para plugar ferramentas locais e servidores MCP sem reescrever o `BrainService`;
3. Feedback visual em tempo real via campo `activity` no WebSocket (preparando a carinha animada da Etapa 4).

## Decisões

### 1. Divisão em 3 Blocos Incrementais
- **Bloco 3A (sem OAuth):**
  - Motor de **Tool Calling** nativo (Groq + Gemini) com loop limitado (`max 3` iterações) e emissão de `activity`;
  - **Data e Hora** (`get_current_datetime`, fuso `America/Sao_Paulo`);
  - **Previsão do Tempo** (`get_weather` via **Open-Meteo**, grátis sem chave, com cascata: cidade citada → localização atual enviada pelo cliente/Cloudflare → fallback `Apucarana, PR` do perfil);
  - **Busca na Web** (`web_search`): tenta **Tavily** (1.000 buscas/mês grátis, mais rápido) quando `TAVILY_API_KEY` estiver configurada e faz **fallback automático para Gemini Google Search** (`tools: [{ google_search: {} }]`) usando a `GEMINI_API_KEY` já existente;
  - **Piadas** (`search_jokes`): busca páginas brasileiras de piadas no Tavily e entrega ao modelo trechos sorteados do texto, para ele contar uma piada pronta em vez de inventar. Cada pedido gasta 1 busca da cota.
  - **Timer / Lembrete rápido** (`set_timer`): agenda lembretes em segundos/minutos e avisa proativamente em voz alta quando o tempo termina.
- **Bloco 3B (Contas Google via OAuth 2.0):**
  - **Google Agenda** (consultar compromissos e criar eventos por voz);
  - **Gmail** (**somente leitura**, com suporte a múltiplas contas: pessoal e faculdade);
  - **Google Tasks** (consultar e criar tarefas).
- **Bloco 3C (Música + Memória Longa):**
  - **Spotify Web API** (conta Premium Estudante): música atual + dispositivos, controles completos (play, pause, próxima, anterior, volume, shuffle, repeat, curtir atual, trocar dispositivo), buscar e tocar ou colocar na fila (incluindo playlists pessoais) e salvar música atual em playlist;
  - **Memória Longa local (`backend/data/notes.json`, fora do Git):** ferramentas `remember_note`, `recall_notes` e `forget_note` para a Kiki guardar e recuperar fatos/lembretes persistentes entre dias.

### 2. Fora de Escopo (Decisão Consciente)
- **WhatsApp:** ligações não têm API oficial e envio em conta pessoal depende de soluções não-oficiais que exigem container 24/7 e oferecem risco à conta pessoal; mantido fora da Etapa 3.

## Consequências
- **Positivas:** toda nova ferramenta é apenas 1 módulo isolado registrado no `ToolRegistry`, com validação Zod de argumentos e testes unitários independentes.
