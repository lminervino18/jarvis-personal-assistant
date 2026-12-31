import type { Scene, VoiceProfile, VoiceTone } from "@jarvis/contracts";
import type { SpokenLine } from "../videos/speech-line.js";

interface Direction {
  /** How the script is written for this profile. */
  script: string;
  /** What the voice is told; the conversational profile leaves the voice as it is. */
  acting?: string;
  stability: number;
}

export const VOICE_PROFILES: Record<VoiceProfile, Direction> = {
  conversacional: { script: "como se lo contás a un conocido: frases sueltas, conectores, alguna pregunta de verdad", stability: 0.5 },
  comercial: { script: "directo y con ritmo: problema, cambio y qué hacer; frases cortas, verbos concretos", acting: "upbeat, confident, natural", stability: 0.45 },
  energico: { script: "mucho empuje: frases muy cortas, contrastes, una sola idea por vez", acting: "energetic, excited", stability: 0.4 },
  institucional: { script: "claro y sereno: oraciones completas, sin exagerar ni vender", acting: "calm, professional, warm", stability: 0.6 },
  premium: { script: "pocas palabras elegidas, sin apuro y sin adjetivos de más", acting: "calm, elegant, assured", stability: 0.6 },
  storytelling: { script: "una historia con personaje, momento y giro; se entiende sin ver la pantalla", acting: "warm, storytelling", stability: 0.45 },
  explicativo: { script: "un paso por oración, en orden, con palabras de todos los días", acting: "clear, friendly, patient", stability: 0.55 },
  tecnologico: { script: "preciso y simple: qué hace y para qué sirve, sin jerga", acting: "clear, confident, modern", stability: 0.5 },
  emocional: { script: "una situación humana concreta, sin golpes bajos ni frases hechas", acting: "warm, heartfelt, soft", stability: 0.45 },
  minimalista: { script: "lo mínimo: frases de tres a seis palabras y silencios", acting: "soft, understated, calm", stability: 0.6 },
};

const TONES: Record<VoiceTone, string> = {
  cercano: "warm, conversational",
  curioso: "curious",
  entusiasta: "upbeat, enthusiastic",
  confiado: "confident, assured",
  serio: "serious",
  calido: "warm, gentle",
  sorprendido: "pleasantly surprised",
  complice: "playful, knowing",
};

const NATURAL = "natural, conversational";

/** The lines of a script with the direction each needs: one is given when the intention changes, since a direction lasts until the next. */
export function directedLines(scenes: readonly Scene[], profile: VoiceProfile): SpokenLine[] {
  const base = VOICE_PROFILES[profile].acting;
  let current: string | undefined;
  return scenes.flatMap((scene) => {
    if (!scene.narration) return [];
    const wanted = scene.narration.tone ? TONES[scene.narration.tone] : (base ?? (current ? NATURAL : undefined));
    const changes = wanted !== undefined && wanted !== current;
    current = wanted;
    return [{ text: scene.narration.text, ...(changes ? { direction: wanted } : {}) }];
  });
}

export function profilesForPlanner(): string {
  return Object.entries(VOICE_PROFILES).map(([name, { script }]) => `  · ${name}: ${script}.`).join("\n");
}
