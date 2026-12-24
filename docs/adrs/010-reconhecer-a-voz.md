# ADR #010 — Reconhecer a voz do dono

**Data:** 2026-12-24  
**Status:** Aprovado

## Contexto

O Didi quer que a Kiki o chame pelo apelido só quando for ele falando. Com outra pessoa, ou na dúvida, ela não usa nome nenhum. Ele também quer poder deixá-la respondendo só a ele. É um complemento, não uma medida forte de segurança: uma gravação da voz dele engana o sistema.

## Decisões

1. **No próprio aparelho:** o cálculo roda dentro da página, em um Web Worker com `onnxruntime-web`. O código é um só para o app do celular, o do PC e o navegador. A marca da voz (192 números) fica no `localStorage` e nunca é enviada; a nuvem recebe apenas `owner`, `other` ou `unsure`. Por isso cada aparelho aprende separado, o que também ajusta a marca ao microfone dele.

2. **Modelo CAM++ da 3D-Speaker (Apache 2.0):** comparado com outros dois usando 37 brasileiros. A versão de 8 bits tem 8,7 MB, com praticamente a mesma precisão. A original era lenta no celular (cerca de 4 s para uma fala de 3,5 s) e passava do limite de 25 MB por arquivo da Cloudflare.

3. **Seis frases para ensinar:** as duas últimas são ditas de mais longe. Cada frase precisa ter ao menos 1,2 s de voz e combinar com as anteriores; senão, é repetida. Só troca a marca antiga quando todas dão certo.

4. **Limite que acompanha o tamanho da fala:** 40% de semelhança para falas de até 0,6 s, subindo até 50% a partir de 1,8 s. Abaixo de 35%, é outra pessoa. No meio, dúvida. Os limites vieram de vozes tocadas em um alto-falante e gravadas pelo microfone do celular, não dos áudios limpos: o som do quarto deixa vozes diferentes mais parecidas.

   | Trechos de 2 s | Reconhece o dono | Aceita outra pessoa |
   | :--- | :--- | :--- |
   | Áudio limpo, limite de 40% | 94% | 2,7% |
   | Pelo celular, limite de 40% | 98% | 19,3% |
   | Pelo celular, limite de 50% | 98% | 4,6% |

5. **Sem atrasar a resposta:** a página envia o áudio e confere a voz ao mesmo tempo em que a nuvem transcreve. A nuvem espera a conferência por no máximo 1,5 s depois da transcrição; passou disso, trata como dúvida. No celular, a conferência leva cerca de 0,65 s.

6. **O nome sai de três jeitos:** um aviso no prompt, uma marca na própria fala (`[outra pessoa, não é o Didi]`), que fica no histórico, e um filtro que remove o apelido quando ele é usado como chamado. Só com o aviso, a IA respondia "Você é o Didi" para a visita. Falar *do* Didi continua permitido.

7. **Três usos, escolhidos no menu e guardados na nuvem para cada aparelho:**

   | Uso | O que muda |
   | :--- | :--- |
   | Desligado (padrão) | Nada: responde a todos e nem confere a voz |
   | Diferenciar visitas | Responde a todos; só o dono é chamado pelo apelido e só ele acessa agenda, e-mails, tarefas e notas |
   | Modo segurança | Só responde à voz do dono |

8. **Visitas têm uma conversa separada:** a IA não recebe o perfil nem o histórico do dono, e as ferramentas marcadas com `ownerOnly` deixam de existir para ela. Uma visita também não confirma ações como desligar o computador.

9. **Sair do modo segurança:** com o PIN de acesso, digitado no menu, ou por voz. O PIN é conferido na nuvem e funciona mesmo se o reconhecimento falhar. Tem um limite de tentativas próprio, separado do login: 10 palpites errados custam um minuto de espera. Por voz, não basta a conversa ter começado com o dono: aquela frase precisa ser reconhecida como dele. Desligado, ela volta ao uso "Desligado".

10. **Um minuto de confiança:** reconhecido o dono, uma fala curta que ficaria na dúvida ("sim", "e amanhã?") ainda conta como dele. Uma voz claramente diferente encerra essa confiança.

11. **Sem travar nem falar demais:** na dúvida, ela pede uma vez para repetir e depois lembra do PIN. Para outra pessoa, explica o modo uma vez por minuto; nos outros chamados fica em silêncio.

## Consequências

- Falas muito curtas, rouquidão, distância e barulho aumentam as dúvidas. O painel mostra a semelhança da última fala, para ajustar os limites com a voz real.
- Vozes muito parecidas ainda podem ser confundidas.
- O motor (15 MB) não fica no Git. `npm run setup:voice` o baixa e confere o SHA-256; `npm run cf:deploy` faz isso sozinho. Sem ele, a opção não aparece no painel.
- No modo segurança, texto digitado também não é atendido, e o menu não deixa ensinar outra voz.
- O modo segurança esconde a conversa do menu, mas as cenas da casa e as contas conectadas continuam à vista de quem tocar na tela.
- Em "Diferenciar visitas", texto digitado conta como do dono.
- Os limites ainda precisam ser confirmados com a voz real do dono.
