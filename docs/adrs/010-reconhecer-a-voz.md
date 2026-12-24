# ADR #010 — Reconhecer a voz do dono

**Data:** 2026-12-24  
**Status:** Aprovado (etapa 1)

## Contexto

O Didi quer que a Kiki o chame pelo apelido só quando for ele falando. Com outra pessoa, ou na dúvida, ela não usa nome nenhum. É um mimo, não uma medida de segurança: uma gravação da voz dele engana o sistema.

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

7. **Sem marca, nada muda:** quem não ensinou a voz é tratado como dono, e texto digitado também. No navegador comum, "Kiki, ..." dito de uma vez chega só como texto; com a voz ensinada, conta como dúvida.

## Consequências

- Falas muito curtas, rouquidão, distância e barulho aumentam as dúvidas. O painel mostra a semelhança da última fala, para ajustar os limites com a voz real.
- Vozes muito parecidas ainda podem ser confundidas.
- O motor (15 MB) não fica no Git. `npm run setup:voice` o baixa e confere o SHA-256; `npm run cf:deploy` faz isso sozinho. Sem ele, a opção não aparece no painel.
- Outra pessoa ainda pode pedir a agenda ou os e-mails. O modo que responde só ao dono fica para a etapa 2, depois de medir com a voz dele.
