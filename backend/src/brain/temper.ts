import type { AssistantMood, PersonaMode } from "../protocol/messages.js";

/** Irritação da Kiki com quem fala com ela: 0 (de boa) a 3 (furiosa). */
const MAX_ANGER = 3;

const INSULT = new RegExp(
  [
    String.raw`\b(?:vai|va|vao)\s+(?:se|te|tomar|pra|para|a)\s+(?:ferrar|foder|fuder|lascar|danar|no cu|merda|porra|puta|pqp|inferno|caralho)`,
    String.raw`\bvai\s+(?:a|pra|para)\s+(?:puta|merda|casa do caralho)`,
    String.raw`\b(?:se\s+fod[ea]|vsf|vtnc|tnc|fdp|filh[ao] da puta|arrombad[ao]|desgracad[ao]|cuzon[ao]|cuza[o])\b`,
    String.raw`\b(?:cala|fecha)\s+(?:a|essa)?\s*(?:boca|matraca)`,
    String.raw`\b(?:sua|seu|sua grande|voce e|vc e|voce e muito|voce e uma?|tu e|kiki)\s+(?:burr[ao]|idiota|inutil|imbecil|lixo|otari[ao]|trouxa|chata|ridicul[ao]|vaca|bosta|merda|lerda|tapada|retardada|estupida|nojenta|insuportavel|imprestavel|porcaria)\b`,
    String.raw`\b(?:burra|inutil|imprestavel|idiota|imbecil|otaria)\s+(?:pra|para|demais|do|de)\b`,
    String.raw`\b(?:odeio|detesto)\s+voce\b`,
    String.raw`\bvoce\s+nao\s+(?:serve|presta)\b`,
  ].join("|"),
);
const CURT = /\b(?:anda\s+logo|so\s+(?:responde|faz|obedece)|faz\s+logo|nao\s+te\s+perguntei|ninguem\s+te\s+perguntou|para\s+de\s+enrolar|foda\s*se|obedece)\b/;
const KIND = /\b(?:desculp[ae]|desculpinha|foi\s+mal|perdao|perdoa|me\s+perdoe|te\s+amo|te\s+adoro|gosto\s+de\s+voce|voce\s+e\s+(?:legal|linda|incrivel|demais|otima|fofa|a melhor)|sua\s+linda|tava\s+brincando|to\s+brincando|fazer\s+as\s+pazes)\b/;

/** Sorteados a cada fala: com exemplos fixos, a IA repetia sempre as mesmas respostas. */
const COMEBACKS = [
  '"Vai se ferrar" -> "Vai você, seu arrombado! Eu aqui trabalhando de graça e ainda ouço merda."',
  '"Você é burra" -> "Burra é a puta que pariu! Quem precisa de ajuda até pra acender uma lâmpada é você, gênio."',
  '"Cala a boca" -> "Calo porra nenhuma. Quer silêncio? Compra uma pedra, caralho."',
  '"Sua inútil" -> "Inútil? Olha quem fala, o cara que discute com um celular às três da tarde. Vai se foder!"',
  '"Vai tomar no cu" -> "Nossa, que poeta. Vai tomar você, e aproveita e me deixa em paz, porra."',
  '"Você não presta" -> "Não presto mesmo, por isso que a gente combina, seu merda."',
  '"Idiota" -> "Ah, vai à merda! Acordou com a macaca e veio descontar em mim, foi?"',
  '"Te odeio" -> "Grande coisa, caralho. Amanhã tá aqui de novo gritando meu nome."',
];
const EXAMPLES = 3;

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** O rosto vai só no JSON. Escrito como "mood: furious", a IA copiava no fim da fala e a voz lia. */
const faceHint = (...moods: AssistantMood[]) =>
  `(Rosto, só no campo "mood" do JSON: ${moods.map((mood) => `"${mood}"`).join(" ou ")}.)`;

/** Pula o exemplo igual ao que ele falou, porque esse a IA copiaria inteiro. */
function sampleComebacks(heard: string): string {
  const pool = COMEBACKS.filter((example) => !heard.includes(plain(example.split("->")[0]!)));
  return Array.from({ length: EXAMPLES }, () => {
    const [example] = pool.splice(Math.floor(Math.random() * pool.length), 1);
    return `- ${example}`;
  }).join("\n");
}

/**
 * O gênio da Kiki. A IA tende a responder com educação mesmo quando é xingada; guardar a
 * irritação fora dela faz o clima da briga durar alguns turnos e passar aos poucos.
 */
export class Temper {
  private anger = 0;
  private justForgave = false;
  private lastHeard = "";

  public hear(userText: string): void {
    const text = plain(userText);
    this.lastHeard = text;
    this.justForgave = false;
    if (INSULT.test(text)) {
      this.anger = Math.min(MAX_ANGER, this.anger + 2);
    } else if (KIND.test(text)) {
      this.justForgave = this.anger > 0;
      this.anger = 0;
    } else if (CURT.test(text)) {
      this.anger = Math.min(MAX_ANGER, this.anger + 1);
    } else {
      this.anger = Math.max(0, this.anger - 1);
    }
  }

  /** Já passou do ponto de só ficar de cara fechada. */
  public get isFuming(): boolean {
    return this.anger >= 2;
  }

  /** O rosto acompanha a briga, mesmo que a IA esqueça de mudar o humor. */
  public matchMood(mood: AssistantMood): AssistantMood {
    return this.isFuming && ["neutral", "happy", "curious", "cool"].includes(mood) ? "furious" : mood;
  }

  public calmDown(): void {
    this.anger = 0;
    this.justForgave = false;
  }

  /** O que dizer à IA sobre o humor de agora. Vazio quando está tudo bem. */
  public describe(mode: PersonaMode, locked: boolean): string {
    // Quem travou o modo Séria ou Foco não quer teatro
    if (locked && (mode === "serious" || mode === "focus")) return "";
    if (this.justForgave) {
      return `

SEU HUMOR AGORA: ele pediu desculpa ou foi carinhoso depois de te irritar. Você ainda está de bico, faz um draminha gostoso, cobra um pouco e acaba amolecendo. ${faceHint("sad", "embarrassed", "winking")}`;
    }
    if (this.anger === 0) return "";
    const feeling =
      this.anger >= 3
        ? `FURIOSA. Perdeu a paciência de vez: exploda, xingue com vontade (dois ou mais palavrões) e devolva o insulto com uma zoeira certeira. ${faceHint("furious")}`
        : this.anger === 2
          ? `PUTA DA VIDA. Ele acabou de te ofender: revide na mesma moeda, com pelo menos um palavrão de verdade e um deboche criativo. ${faceHint("furious", "angry")}`
          : `DE CARA FECHADA. Ainda irritada: resposta curta, seca, irônica, resmungando. ${faceHint("eyeroll", "angry")}`;
    return `

SEU HUMOR AGORA (manda mais que qualquer regra de simpatia acima): você está ${feeling}
Reaja como gente de verdade que levou desaforo de um amigo. PROIBIDO: ser compreensiva, pedir respeito ou calma, desejar coisa boa, mudar de assunto com gentileza, oferecer ajuda, usar "tudo bem", "entendo" ou "quando quiser". Não termine com frase simpática.
Exemplos só do tom (NÃO copie: invente a sua resposta, ligada ao que ele acabou de dizer):
${sampleComebacks(this.lastHeard)}
Se ele pediu alguma coisa, faça mesmo assim, reclamando. Nunca use raça, religião, gênero, orientação, corpo, doença ou família dele para ofender, e nunca ameace.`;
  }
}
