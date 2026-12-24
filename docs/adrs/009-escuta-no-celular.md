# ADR #009 — Escuta de "Kiki" no celular, com a tela apagada

**Data:** 2026-12-24  
**Status:** Aprovado

## Contexto

O app Android nasceu com um botão de microfone. O Didi quer deixar o celular no quarto, com a tela apagada, e só chamar "Kiki": a tela acende e ela já escuta, sem toque nenhum.

## Decisões

1. **Serviço em primeiro plano (`WakeWordService`):** o Android só deixa um app usar o microfone fora da tela se ele mostrar uma notificação fixa. Ela tem o botão "Parar de ouvir". O serviço precisa ser iniciado com o app na tela; por isso, depois de reiniciar o celular ou atualizar o app, o `RestartReceiver` abre a Kiki por um instante, e ela se recolhe sozinha. Se foi fechada pelo botão "Fechar a Kiki", continua fechada.

2. **Reconhecimento no próprio celular (Vosk):** é o mesmo modelo de português do app do PC, sem internet e sem custo. A tarefa `wakeModel` do Gradle o copia de `desktop/models` para dentro do app. Nada do que é ouvido em espera sai do aparelho.

3. **Transcrição livre em vez de lista de palavras (`CallDetector`):** o modelo não conhece o nome "Kiki" e escreve "que que", ou só "que". Escolhendo numa lista curta, 85 de 100 frases comuns de teste com "que" chamavam a Kiki; transcrevendo livremente e exigindo que a frase *comece* pelo nome, só 1 de 100. Como "ki" e "ke" também viram "que", o "que" sozinho só vale quando a voz tem **duas sílabas**, contadas pelos picos de volume (`findSyllables`): nos áudios de teste, nenhum "ki", "ke", "quê" ou "quem" chamou, e 78 de 80 "Kiki" chamaram. Perguntas como "que que foi?" são ignoradas de propósito.

4. **Economia de bateria (`VoiceGate`):** o reconhecedor só trabalha quando há som acima do barulho de fundo. Em um quarto quieto, o uso caiu de 32% para cerca de 4% de um núcleo do processador.

5. **Um dono do microfone por vez:** a página avisa cada mudança de estado (`setWakeMode`). Em espera quem ouve é o serviço; durante a conversa, a página; enquanto a Kiki fala, o serviço volta a ouvir só pedidos para parar.

6. **Abrir a tela:** usa a permissão "aparecer sobre outros apps". O chamado fica guardado no serviço, e não no pedido de abertura, para outro app não conseguir fingir que chamaram a Kiki.

7. **Apagar a tela:** quando é a Kiki que acende a tela, ela apaga cerca de 20 segundos depois do fim da conversa. Um toque volta ao tempo normal do celular. O ajuste (`userActivityTimeout`) não é oficial do Android; se um dia sumir, passa a valer o tempo do celular.

8. **Fechar de vez:** o botão "Fechar a Kiki" do painel encerra o app e a escuta. Ela só volta a ouvir quando o app é aberto de novo. Minimizar o app não encerra a escuta.

9. **Conexão parada:** depois de muito tempo com a tela apagada, a conexão pode ter caído sem aviso. Se a nuvem não responder ao chamado em 2,5 segundos, a página abre outra conexão e chama de novo.

10. **Pedido junto com o nome:** em "Kiki, acende a luz", o serviço guarda o áudio da frase (até 12 segundos) e a página o envia como o pedido, sem abrir o microfone de novo. No celular, com vozes sintéticas, funcionou em 28 de 32 frases.

11. **Só um aparelho responde:** celular e PC podem ouvir o mesmo "Kiki". O primeiro a avisar a nuvem fica com a conversa; o outro volta a esperar em silêncio.

12. **Sair da frente:** se a Kiki apareceu por cima de outro app ou da tela de bloqueio, ela se recolhe 8 segundos depois do fim da conversa. Um toque na tela cancela isso.

13. **Lembretes:** com a tela apagada, a Kiki acende a tela antes de avisar.

14. **Página sempre atual:** o app mostra a página da nuvem. Ela confere se há versão nova ao reconectar e a cada 30 minutos, e só recarrega em repouso, com o painel fechado.

## Consequências

- O app ficou maior, por levar o modelo de voz, e só é montado para processadores `arm64-v8a`.
- Montar o app exige baixar o modelo antes, com `npm run setup:model` em `desktop/`.
- A Kiki funciona por cima da tela de bloqueio: quem estiver perto consegue falar com ela sem desbloquear o celular.
- Os números de acerto acima vêm de vozes sintéticas. Com voz real, à distância e com música ou TV ligada, ainda falta medir.
