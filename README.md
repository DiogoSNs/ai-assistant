<p align="center">
  <img src="docs/images/kiki.gif" width="100%" alt="Kiki: o rosto redondo dela passa por várias expressões, de feliz a brava" />
</p>

A Kiki é uma assistente de voz que mora em uma tela redonda. Ela atende pelo nome, conversa em português, controla a música, a luz do quarto e o computador, e demonstra no rosto o que está sentindo. Se for bem tratada, se derrete. Se for cutucada demais, perde a paciência.

É um projeto pessoal, feito do zero: o motor que desenha o rosto, o cérebro na nuvem, o app para Windows e o app para Android. Tudo roda em planos gratuitos.

**TypeScript** · **Cloudflare Workers** · **Kotlin** · **Electron** · **Canvas 2D** · **WebSocket** · **Vosk**

## Expressões

São 24 rostos desenhados por código, sem imagens prontas. Cada traço é movido por molas simuladas, então uma emoção se transforma na outra em vez de simplesmente trocar.

<p align="center">
  <img src="docs/images/expressoes.png" width="860" alt="As 24 expressões da Kiki, entre elas feliz, apaixonada, confusa, chorando, furiosa e dormindo" />
</p>

## Reações ao toque

Ela percebe como está sendo tratada. O círculo azul mostra o dedo ou o mouse.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/images/carinho.gif" width="250" alt="Carinho no topo da tela: ela fecha os olhos e depois se apaixona" /></td>
    <td align="center" width="33%"><img src="docs/images/cutucadas.gif" width="250" alt="Cutucadas seguidas: ela fica brava, furiosa e então chora" /></td>
    <td align="center" width="33%"><img src="docs/images/sacudir.gif" width="250" alt="Sacudida: os olhos viram espirais" /></td>
  </tr>
  <tr>
    <td align="center" valign="top"><b>Carinho</b><br />Primeiro ela só curte. Se continuar, se apaixona.</td>
    <td align="center" valign="top"><b>Cutucadas</b><br />Fica brava, depois furiosa, e acaba chorando. Um carinho acalma.</td>
    <td align="center" valign="top"><b>Sacudida</b><br />Vale chacoalhar o celular ou esfregar bem rápido.</td>
  </tr>
</table>

## Durante a conversa

<table>
  <tr>
    <td align="center" width="25%"><img src="docs/images/ouvindo.gif" width="190" alt="Ouvindo: olhos atentos e cabeça inclinada" /></td>
    <td align="center" width="25%"><img src="docs/images/pensando.gif" width="190" alt="Pesquisando: olhos focados e uma lupa no canto" /></td>
    <td align="center" width="25%"><img src="docs/images/falando.gif" width="190" alt="Falando: a boca se move com a voz" /></td>
    <td align="center" width="25%"><img src="docs/images/musica.gif" width="190" alt="Música tocando: o rosto vira uma onda sonora" /></td>
  </tr>
  <tr>
    <td align="center" valign="top"><b>Ouvindo</b></td>
    <td align="center" valign="top"><b>Pesquisando</b><br />O ícone muda com a tarefa.</td>
    <td align="center" valign="top"><b>Falando</b><br />A boca segue o volume da voz.</td>
    <td align="center" valign="top"><b>Música no Spotify</b></td>
  </tr>
</table>

<table align="center">
  <tr>
    <td align="center" width="50%"><img src="docs/images/revirar.gif" width="190" alt="Ela revira os olhos por baixo da pálpebra, com a boca reta" /></td>
    <td align="center" width="50%"><img src="docs/images/sono.gif" width="190" alt="Ela cansa, boceja e dorme" /></td>
  </tr>
  <tr>
    <td align="center" valign="top"><b>Pergunta repetida ou piada ruim</b><br />Ela revira os olhos.</td>
    <td align="center" valign="top"><b>Ninguém por perto</b><br />Ela cansa, boceja e pega no sono.</td>
  </tr>
</table>

## No celular e no PC

No Android, ela ouve "Kiki" mesmo com a tela apagada: acende, responde e se recolhe. O botão de microfone é opcional.

<p align="center">
  <img src="docs/images/celular.png" width="780" alt="App Android: o rosto em tela cheia, a conversa e as opções de aparência" />
</p>

No Windows, é uma janela redonda que flutua sobre os outros programas e se abre em um painel quando preciso. `Alt + K` chama a Kiki de qualquer lugar.

<p align="center">
  <img src="docs/images/desktop.png" width="820" alt="App para Windows: a janela redonda e o painel de conversa aberto" />
</p>

## O que ela faz

| Área | O que dá para pedir |
| :--- | :--- |
| **Conversa** | Cinco modos de personalidade, memória do que foi dito e de fatos que o usuário pede para guardar |
| **Voz do dono** | Diferencia o dono das visitas ou, no modo segurança, só responde a ele. Sai com a voz dele ou com o PIN |
| **Dia a dia** | Lembretes (criar, consultar e cancelar), previsão do tempo, busca na web, piadas |
| **Google** | Agenda, tarefas e leitura do Gmail, em mais de uma conta |
| **Spotify** | Busca, playlists, volume e escolha do aparelho em que a música toca |
| **Computador** | Volume, mídia e aplicativos. Desligar, bloquear ou fechar algo pede confirmação |
| **Casa** | Luz do quarto por Bluetooth, Home Assistant e webhooks |

## Como funciona

O cérebro fica na nuvem e os aparelhos são corpos: cada um envia o que ouviu e recebe texto, voz e emoção pela mesma conexão. Por isso a personalidade, as contas conectadas e o que ela guardou na memória são os mesmos em todo lugar.

```mermaid
flowchart LR
    subgraph corpos [Corpos]
        A["Android<br/>Kotlin"]
        W["Windows<br/>Electron"]
        N["Navegador<br/>PWA"]
    end
    subgraph nuvem [Cloudflare]
        S["Sessão<br/>estados e turnos"]
        C["Cérebro<br/>personalidade, memória<br/>e ferramentas"]
        D[("SQLite")]
    end
    A <-->|WebSocket| S
    W <-->|WebSocket| S
    N <-->|WebSocket| S
    S <--> C
    C <--> D
    S --> V["Whisper e<br/>Google TTS"]
    C --> L["Groq<br/>reserva: Gemini"]
    C --> E["Google, Spotify,<br/>clima, web, casa"]
```

## Problemas que valeram a pena

**Um nome que o reconhecedor não conhece.** O modelo de voz offline em português escreve "que" ou "que que" quando ouve "Kiki". Escolher entre palavras prontas fazia 85 de 100 frases comuns com "que" chamarem a assistente. A solução foi transcrever livremente e contar as sílabas pelos picos de volume: nos testes com vozes sintéticas, os alarmes falsos caíram para 1 em 100, e 78 de 80 chamados foram ouvidos. [ADR 009](docs/adrs/009-escuta-no-celular.md)

**Ouvir o tempo todo sem gastar a bateria.** O reconhecedor só trabalha quando há som acima do ruído de fundo. Em um quarto quieto, o uso caiu de 32% para cerca de 4% de um núcleo do processador.

**Uma lâmpada que só obedece ao app do fabricante.** Ela não tem Wi-Fi, só Bluetooth, e o fabricante não documenta o formato. O app Android reproduz os anúncios Bluetooth que a lâmpada espera, com contador e verificação de erro refeitos a cada comando, e só diz que deu certo depois que ela confirma. [ADR 005](docs/adrs/005-casa-inteligente.md)

**Uma IA educada demais.** Modelos de linguagem respondem a um insulto com gentileza. A irritação da Kiki é calculada fora do modelo, dura alguns turnos e só passa com o tempo ou com um pedido de desculpas. [ADR 002](docs/adrs/002-cerebro-llm.md)

**Saber quem está falando.** Ela só chama o dono pelo apelido, e a comparação de voz roda no próprio aparelho, sem enviar a marca da voz a ninguém. Com áudios limpos o limite parecia fácil de escolher; gravando pelo microfone do celular, 19% das outras vozes passavam. Refazer a medição nessas condições baixou para menos de 5%. [ADR 010](docs/adrs/010-reconhecer-a-voz.md)

**Custo zero de verdade.** Quando um provedor de IA falha ou atinge o limite, outro assume. A voz tem uma trava mensal abaixo da cota gratuita.

## Rodando o projeto

Precisa do Node.js 22 ou mais novo e das chaves de API listadas em [`backend/.env.example`](backend/.env.example), que deve ser copiado para `backend/.env`.

```bash
cd backend
npm install
npm run dev     # http://localhost:3001
npm test
```

O [guia de instalação](docs/instalacao.md) explica a publicação na nuvem e os apps para Windows e Android.

## Estrutura

| Pasta | Conteúdo |
| :--- | :--- |
| [`backend/`](backend/) | Cérebro, sessão, ferramentas e a página com o rosto |
| [`desktop/`](desktop/) | App para Windows e escuta offline |
| [`android/`](android/) | App para Android, escuta com a tela apagada e luz por Bluetooth |
| [`docs/`](docs/) | Instalação, protocolo e decisões de arquitetura |

As decisões do projeto estão registradas em ordem:
[fundação](docs/adrs/001-fundacao.md),
[cérebro](docs/adrs/002-cerebro-llm.md),
[voz](docs/adrs/003-pipeline-voz.md),
[ferramentas](docs/adrs/004-ferramentas.md),
[casa inteligente](docs/adrs/005-casa-inteligente.md),
[corpo virtual](docs/adrs/006-corpo-virtual.md),
[nuvem](docs/adrs/007-nuvem-cloudflare.md),
[app para Windows](docs/adrs/008-app-desktop-windows.md),
[escuta no celular](docs/adrs/009-escuta-no-celular.md) e
[reconhecimento da voz](docs/adrs/010-reconhecer-a-voz.md).
O contrato entre o cérebro e os corpos está em [protocolo](docs/protocol.md).

O próximo corpo planejado é físico: uma telinha redonda com ESP32-S3.

## Inspirações

O código do rosto foi escrito do zero, com referência visual em:

- [Contraill/mochi](https://github.com/Contraill/mochi), pelas escalas de reação e pelos olhos arredondados. Os GIFs originais daquele projeto pertencem à marca Dasai e não são distribuídos aqui.
- `summerr.exe`, pela física elástica e pela tontura ao sacudir.
- `txp666/otto-emoji-gif-component`, pelas expressões minimalistas em alto contraste.
