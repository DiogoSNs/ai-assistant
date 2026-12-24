import {
  AssistantMoodSchema,
  PersonaModeSchema,
  type AssistantMood,
  type PersonaMode,
} from "../protocol/messages.js";

// ============================================================================
// Limpeza da fala: nada do que é interno (humor, modo, JSON, cena) vira voz
// ============================================================================

const MOODS = AssistantMoodSchema.options.join("|");
const MODES = PersonaModeSchema.options.join("|");
const IDS = `(?:${MOODS}|${MODES})`;
const QUOTE = `["'“”*\`]*`;

/** Humores em português, como a IA os anuncia. "Modo furiosa" não existe: é sempre vazamento. */
const FEELINGS =
  "furios[ao]|brav[ao]|irritad[ao]|raivos[ao]|nervos[ao]|feliz|triste|chatead[ao]|debochad[ao]|carinhos[ao]|apaixonad[ao]|envergonhad[ao]|t[ií]mid[ao]|confus[ao]|surpres[ao]|cansad[ao]|chorando|rindo|neutr[ao]|zoeira";
const MODE_NAMES = "descontra[ií]d[ao]|s[eé]ri[ao]|criativ[ao]|foco|tranquil[ao]";

/** Campo com o nome interno: `mood: furious`, `"mode": "playful"`, `(mood = angry)`, `modo: playful`. */
const FIELD = new RegExp(
  `[\\[({]*\\s*${QUOTE}(?<![\\p{L}\\p{N}])(?:(?:mood|mode)${QUOTE}\\s*[:=-]?|(?:humor|modo)${QUOTE}\\s*[:=])\\s*${QUOTE}${IDS}(?![\\p{L}\\p{N}])${QUOTE}\\s*[\\])}]*[ \\t]*[,;|.]?`,
  "giu",
);
const ANNOUNCED = `(?:modo|humor|mode|mood)[\\s:]*${QUOTE}`;
const ANNOUNCEMENT_WORD = new RegExp(`^(?:modo|humor|mode|mood|e|on|ativad[ao]|ligad[ao]|${FEELINGS}|${MODE_NAMES}|${IDS})$`, "iu");
/** Frase inteira que só anuncia: "Modo furiosa, modo playful." Palavra por palavra, para nunca travar. */
function isAnnouncement(sentence: string): boolean {
  const words = sentence.match(/\p{L}+/gu) ?? [];
  return words.length > 1 && /^(?:modo|humor|mode|mood)$/i.test(words[0]!) && words.every((word) => ANNOUNCEMENT_WORD.test(word));
}
/** O mesmo anúncio colado no começo da fala: "Modo furiosa ativado: vai você!" */
const LEAD = new RegExp(
  `^(?:${ANNOUNCED}(?:${FEELINGS}|${IDS})(?![\\p{L}])${QUOTE}(?:\\s+(?:ativad[ao]|ligad[ao]|on))?\\s*[:,;|–—-]\\s*)+`,
  "iu",
);
const STAGE_WORDS =
  "suspir|ri(?:s|nd|r|u)?(?![\\p{L}])|risad|gargalh|revir|buf(?:a|ando)|chor|solu[cç]|sussurr|cochich|pisc|cruz(?:a|ando)|grit|paus(?:a|ando)|boceja|bocejo|resmung|sorri|fung|respir|bate(?:ndo)?(?![\\p{L}])|faz(?:endo)?\\s+(?:bico|careta|cara)|tom\\s|voz\\s|com\\s+(?:voz|tom|raiva|deboche|ironia|carinho)|em\\s+tom";
/** Cena entre asteriscos ou parênteses: *suspira*, (revira os olhos), (furiosa). */
const STAGE = new RegExp(
  `(?<!\\*)\\*(?!\\*)\\s*(?:(?:${STAGE_WORDS})[^*\\n]{0,60}|(?:${FEELINGS}|${IDS}))\\*(?!\\*)|\\(\\s*(?:(?:${STAGE_WORDS})[^()\\n]{0,60}|(?:${FEELINGS}|${IDS})[^()\\n]{0,20})\\)`,
  "giu",
);

const MODE_LABELS: Record<PersonaMode, string> = {
  playful: "Descontraída",
  serious: "Séria",
  creative: "Criativa",
  focus: "Foco",
  chill: "Tranquila",
};
const NAMED_MODE = new RegExp(`(?<![\\p{L}])(modos?)\\s+${QUOTE}(${MODES})(?![\\p{L}])${QUOTE}`, "giu");

const lastMatch = (text: string, field: string, ids: string) =>
  [
    ...text.matchAll(
      new RegExp(`(?<![\\p{L}])(?:${field})${QUOTE}\\s*[:=-]?\\s*${QUOTE}(${ids})(?![\\p{L}])`, "giu"),
    ),
  ]
    .at(-1)?.[1]
    ?.toLowerCase();

/** Humor e modo que vieram soltos no meio do texto, fora do JSON. */
export function findLooseFields(raw: string): { mood?: AssistantMood; mode?: PersonaMode } {
  return {
    mood: lastMatch(raw, "mood|humor", MOODS) as AssistantMood | undefined,
    mode: lastMatch(raw, "mode|modo", MODES) as PersonaMode | undefined,
  };
}

/** Deixa só o que uma pessoa diria. Vazio quando não sobra nada que se possa falar. */
export function cleanSpokenText(raw: string): string {
  const text = raw
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, " ")
    .replace(/```(?:json)?/gi, " ")
    .replace(/\[([^\]\n]+)\]\((?:https?:|www\.)[^)\s]*\)/g, "$1") // link em markdown: fica o texto
    .replace(/https?:\/\/[^\s)\]]+/gi, " ")
    .replace(FIELD, " ")
    .replace(STAGE, " ")
    .replace(/\[[^\]\n]*\]/g, " ") // "[outra pessoa, não é o Didi]" e afins
    .replace(/[{}[\]]|\(\s*\)/g, " ")
    .replace(/^\s*kiki\s*:\s*/i, "");

  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const spoken = sentences.filter((s) => !isAnnouncement(s)).map((s) => s.replace(LEAD, ""));
  return (spoken.length > 0 ? spoken : sentences)
    .join(" ")
    .replace(NAMED_MODE, (_, word: string, id: string) => `${word} ${MODE_LABELS[id.toLowerCase() as PersonaMode]}`)
    .replace(/\s+([,.!?;:…])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:|.]+(?=\p{L})/u, "")
    .replace(/[\s,;:|]+$/, "")
    .trim();
}
