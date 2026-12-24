import type { AssistantMood, Speaker } from "../protocol/messages.js";

/** Depois de reconhecer o dono, falas curtas ("sim", "e amanhã?") ainda contam como dele. */
const OWNER_TRUST_MS = 60_000;

// O verbo precisa estar perto: em "tira a música e liga o modo segurança" vale o "liga"
const TARGET = "(?: \\w+){0,3}? modo (?:de )?(?:seguranca|seguro)\\b";
const TURN_ON = new RegExp(
  `\\b(?:ativa|ative|ativar|liga|ligue|ligar|coloca|coloque|colocar|bota|entra|entre|entrar|habilita|habilitar)${TARGET}`,
);
const TURN_OFF = new RegExp(
  `\\b(?:desativa|desative|desativar|desliga|desligue|desligar|tira|tire|tirar|sai|saia|sair|desabilita|desabilitar|remove|remover|encerra|encerrar|cancela|cancelar)${TARGET}`,
);
/** Perguntar sobre o modo, ou pedir para não mexer, não é um comando. */
const NOT_A_COMMAND = /\b(?:nao|como|quando|qual|quais|quem|o que|por ?que|pra que|para que)\b.* modo /;

/** "Kiki, ativa o modo segurança" → "on"; "desliga o modo seguro" → "off". */
export function detectSafeModeCommand(text: string): "on" | "off" | null {
  const clean = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (NOT_A_COMMAND.test(clean)) return null;
  if (TURN_OFF.test(clean)) return "off";
  return TURN_ON.test(clean) ? "on" : null;
}

/** Lembra por um minuto que o dono está na conversa, para não duvidar de cada fala curta. */
export class OwnerTrust {
  private until = 0;

  public grant(): void {
    this.until = Date.now() + OWNER_TRUST_MS;
  }

  /** Só a dúvida vira "dono"; quem soou como outra pessoa continua sendo outra pessoa. */
  public settle(heard: Speaker | undefined): Speaker | undefined {
    if (heard === "owner") this.grant();
    if (heard === "other") this.until = 0;
    return heard === "unsure" && Date.now() < this.until ? "owner" : heard;
  }
}

/** Frase pronta, dita sem consultar a IA. */
export interface FixedLine {
  text: string;
  mood: AssistantMood;
}

export const SAFE_MODE_LINES = {
  on: { text: "Modo segurança ligado. Agora eu só respondo à sua voz. Para desligar, é só me pedir ou digitar o PIN no menu.", mood: "cool" },
  off: { text: "Modo segurança desligado. Voltei a conversar com todo mundo!", mood: "happy" },
  alreadyOn: { text: "O modo segurança já está ligado.", mood: "cool" },
  alreadyOff: { text: "O modo segurança já está desligado.", mood: "winking" },
  notTaught: { text: "Primeiro eu preciso conhecer a sua voz neste aparelho. Abre o menu, vai em Aparência e toca em Ensinar.", mood: "curious" },
  onlyOwner: { text: "Isso só o Didi pode ligar.", mood: "eyeroll" },
  stranger: { text: "O modo segurança está ligado, então agora eu só converso com o Didi.", mood: "cool" },
  repeat: { text: "Não reconheci a sua voz. Fala de novo, com uma frase um pouquinho maior?", mood: "confused" },
  usePin: { text: "Ainda não reconheci a sua voz. Se for você, dá para desligar o modo segurança com o PIN, no menu.", mood: "confused" },
  typed: { text: "O modo segurança está ligado, então eu só respondo pela sua voz. Para digitar, desligue ele com o PIN no menu.", mood: "cool" },
} as const satisfies Record<string, FixedLine>;
