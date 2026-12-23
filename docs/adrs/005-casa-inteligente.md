# ADR #005 — Casa Inteligente, Controle do PC e Confirmação de Segurança

- **Data:** 2026-12-23
- **Status:** Aprovado pelo Didi
- **Etapa:** Etapa 4 (Reordenada: Casa Inteligente antes do Corpo Virtual)

## Contexto

Queremos que a Kiki controle dispositivos de casa inteligente (começando por uma lâmpada Wi-Fi Tuya real do Didi e já preparado para futuras tomadas, TV, ar-condicionado e ESPHome), além de controlar o computador Windows (volume master, mídia geral, bloquear/suspender/desligar) com segurança contra comandos acidentais.

## Decisões Arquiteturais

1. **Padrão Adapter (`SmartHomeProvider`) com Home Assistant Real + Simulador Virtual:**
   - **Por que Home Assistant e não Tuya Cloud direto ou Google Home?**
     - O Google Home não expõe API aberta gratuita para assistentes de terceiros dispararem comandos de volta.
     - A Tuya Cloud API gratuita expira periodicamente e amarra o código a uma única marca.
     - O **Home Assistant** é open-source, gratuito, vitalício e unifica 2.500+ marcas (Tuya/Smart Life, Positivo, Intelbras, Sonoff, LG, Samsung, ESPHome) atrás de uma única API REST (`/api/states` e `/api/services`).
   - **`HomeAssistantProvider`:** usa `fetch` puro (100% compatível com Cloudflare Workers na Etapa 6). Quando `HA_URL` e `HA_TOKEN` estão definidos no `.env`, a Kiki conversa com o Home Assistant real (rodando no Docker hoje para teste, ou em nuvem/VPS/hub 24/7 na Etapa 6).
   - **`VirtualHomeProvider`:** fallback automático quando `HA_URL`/`HA_TOKEN` não estão definidos. Persiste o estado em `backend/data/virtual-home.json` (gitignored) com lâmpada RGB, fita LED, tomada do ventilador, ar-condicionado e TV para validação imediata sem hardware.

2. **Controle do PC Windows (`PcControlProvider` — inspirado no OpenUltron):**
   - `WindowsPcControlProvider`: utiliza PowerShell + APIs nativas Win32 (`IAudioEndpointVolume`, `keybd_event`, `LockWorkStation`, `SetSuspendState`, `shutdown`) sem exigir software de terceiros no desenvolvimento local.
   - Na Etapa 6 (Cloudflare Workers), a interface `PcControlProvider` poderá apontar para o **HASS.Agent** via Home Assistant sem mudar a assinatura das ferramentas.

3. **Hierarquia de Confirmação de Segurança (*Safety Approval*):**
   - Inspirada no OpenUltron: ações críticas (`shutdown`, `sleep`, `lock` no PC e desligar todos os dispositivos da casa de uma vez) **nunca** executam na primeira chamada.
   - Um `ConfirmationManager` isolado por sessão registra a ação pendente com validade de **30 segundos** e devolve `confirmationRequired: true` para a Kiki perguntar *"Tem certeza?"* em voz alta.
   - Somente após resposta afirmativa (`confirm_sensitive_action` com `approve: true`) a ação é executada; negativa ou timeout descarta com segurança.

4. **Cenas Compostas (`smart_home_scene`):**
   - 4 cenas prontas (`foco`, `dormir`, `cinema`, `cheguei`) que ajustam múltiplos dispositivos de uma vez e também funcionam graciosamente quando o usuário tem apenas 1 lâmpada cadastrada no Home Assistant.

5. **Painel Visual Ao Vivo no `/voice`:**
   - Exposto via `GET /api/smart-home/state` e `POST /api/smart-home/toggle` (sem poluir o contrato WebSocket do futuro ESP32).

## Como testar com a lâmpada Tuya real via Docker Desktop

```powershell
docker run -d --name homeassistant --restart=unless-stopped -p 8123:8123 -v homeassistant_config:/config ghcr.io/home-assistant/home-assistant:stable
```

1. Acesse `http://localhost:8123`, crie sua conta local.
2. Vá em **Configurações → Dispositivos e serviços → Adicionar integração → Tuya** e escaneie o QR Code com o app **Smart Life / Tuya**.
3. Clique no seu perfil (canto inferior esquerdo) → aba **Segurança** → **Tokens de acesso de longa duração → Criar token**.
4. Cole no `backend/.env`:
   ```env
   HA_URL=http://localhost:8123
   HA_TOKEN=seu_token_aqui
   ```
5. Reinicie o `npm run dev`: a Kiki troca automaticamente do Simulador Virtual para o Home Assistant Real!
