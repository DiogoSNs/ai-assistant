# AI Assistant — Desk Companion

Assistente pessoal com arquitetura desacoplada entre **Cérebro** (backend TypeScript/Hono pronto para rodar 24/7 na nuvem) e **Corpo** (simulador web no PC e futuro hardware ESP32-S3).

## Documentação
- [ADR #001 — Fundação, Stack e Contrato](docs/adrs/001-fundacao.md)
- [Contrato de Comunicação (v1)](docs/protocol.md)

## Como rodar (Etapa 0)
```bash
cd backend
npm install
npm run dev
```

## Testes e checagem de tipos
```bash
cd backend
npm run typecheck
npm test
```
