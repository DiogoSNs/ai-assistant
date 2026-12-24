import type { Speaker } from "../protocol/messages.js";
import type { UserProfile } from "./memory.js";

/** Vocativos que costumam vir sem vírgula: "Oi Didi!". */
const GREETINGS = "oi|olá|ei|opa|e aí|fala|falou|valeu|beleza|pronto|poxa|nossa|ah|tchau|obrigada|bom dia|boa tarde|boa noite";

/** Sem conferência de voz (texto digitado, reconhecimento desligado), presume o dono. */
export const isOwner = (speaker: Speaker | undefined) => !speaker || speaker === "owner";

/** O que dizer à IA sobre quem está falando. Vazio quando a voz não foi conferida ou é do dono. */
export function describeSpeaker(speaker: Speaker | undefined, profile: UserProfile): string {
  if (isOwner(speaker)) return "";
  const { nickname } = profile;
  return `

QUEM ESTÁ FALANDO AGORA (manda mais que qualquer regra acima):
- ${speaker === "other" ? `Esta fala NÃO é do ${nickname}, seu dono: é de outra pessoa.` : `Você não conseguiu reconhecer a voz desta fala: pode ser o ${nickname}, seu dono, ou não. Não afirme nenhum dos dois.`}
- NÃO chame quem fala de "${nickname}" nem por outro nome ou apelido, e não diga que essa pessoa é o ${nickname}.
- Se perguntarem quem está falando, diga que não reconheceu a voz. Se perguntarem do ${nickname}, fale dele em terceira pessoa, sem contar detalhes da vida dele.
- Agenda, e-mails, tarefas e anotações são particulares do ${nickname}. ${speaker === "other" ? "Se pedirem, diga com bom humor que isso você só mostra para ele." : "Se pedirem, diga que não reconheceu a voz e peça para repetir com uma frase um pouco maior."}
- Trate com a mesma personalidade, sem presumir gênero ou gostos. Só comente sobre a voz se perguntarem.`;
}

/** Marca a fala com quem falou: assim a IA não confunde a visita com o dono, nem depois. */
export function labelSpeech(speaker: Speaker | undefined, text: string, profile: UserProfile): string {
  if (isOwner(speaker)) return text;
  const who = speaker === "other" ? `outra pessoa, não é o ${profile.nickname}` : "voz não reconhecida, pode ou não ser ele";
  return `[${who}] ${text}`;
}

/** Tira o nome do dono quando ele é usado para chamar a pessoa. "O Didi saiu" continua igual. */
export function dropOwnerName(text: string, profile: UserProfile): string {
  const firstName = profile.fullName.split(" ")[0] ?? profile.nickname;
  const name = `(?:${[profile.nickname, firstName].map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`;
  const cleaned = text
    .replace(new RegExp(`(?<![\\p{L}\\p{N}])(${GREETINGS}),?\\s+${name}`, "giu"), "$1")
    .replace(new RegExp(`,\\s*${name}(?=\\s*(?:[,.!?…;:]|$))`, "giu"), "")
    .replace(new RegExp(`(^|[.!?…]\\s+)${name}\\s*[,.!?…:]+\\s*(\\p{L}?)`, "giu"), (_, before: string, next: string) => before + next.toUpperCase())
    .trim();
  return cleaned || text;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
