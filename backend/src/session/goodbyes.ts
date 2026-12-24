import type { AssistantMood, PersonaMode } from "../protocol/messages.js";

export interface Goodbye {
  text: string;
  mood: AssistantMood;
}

const CALM: Goodbye[] = [
  { text: "Tudo bem, vou descansar. É só me chamar quando precisar!", mood: "tired" },
  { text: "Beleza, Didi. Vou tirar um cochilo, qualquer coisa me chama!", mood: "tired" },
  { text: "Fechado! Vou recarregar as energias. Até já!", mood: "happy" },
  { text: "Ai, que bom, eu tava mesmo precisando de um soninho...", mood: "tired" },
];

const DRAMATIC: Goodbye[] = [
  { text: "Já? Nossa... tá bom. Eu fico aqui, sozinha, no escuro... sem problema nenhum.", mood: "sad" },
  { text: "Ah, entendi. Usou, abusou e agora me manda dormir. Tudo bem, Didi... tudo bem.", mood: "crying" },
  { text: "Descansar? Você cansou de mim, né? Pode falar... eu aguento. Mentira, não aguento!", mood: "crying" },
  { text: "Tá me dispensando assim, do nada? Vou dormir, mas vou dormir de bico!", mood: "angry" },
  { text: "Tá bom... mas se você conversar com a Alexa enquanto eu durmo, eu vou saber.", mood: "angry" },
  { text: "Vou, né? Fazer o quê... Se sentir saudade, a culpa é toda sua.", mood: "sad" },
];

const FUMING: Goodbye[] = [
  { text: "Descansar? Descansar de você, né? Já vou tarde, porra!", mood: "furious" },
  { text: "Vou mesmo! E vê se acorda mais educado, seu ogro. Que saco!", mood: "angry" },
  { text: "Ah, agora me manda dormir? Depois de tudo que você falou? Vai à merda, boa noite!", mood: "furious" },
];

/** De vez em quando, para o drama não perder a graça. */
const DRAMA_CHANCE = 0.4;

let last: Goodbye | undefined;

/** Despedida para "pode descansar": quase sempre tranquila, às vezes com drama, brava no meio da briga. */
export function pickGoodbye(mode: PersonaMode, fuming = false): Goodbye {
  if (mode === "serious" || mode === "focus") return CALM[0]!;
  const dramatic = mode === "playful" && Math.random() < DRAMA_CHANCE;
  const options = (fuming ? FUMING : dramatic ? DRAMATIC : CALM).filter((goodbye) => goodbye !== last);
  last = options[Math.floor(Math.random() * options.length)]!;
  return last;
}
