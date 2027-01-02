import { MusicKind, CaptionStyle, VoiceProfile, type BoardLayer, type StudioPlan } from "@jarvis/contracts";
import { lostMoments, momentMs, type SceneWord } from "@jarvis/video/studio";
import { z } from "zod";
import { CAPTION_STYLES } from "./caption-styles.js";
import { isBoard, layerTexts } from "./layer-texts.js";
import { songNamed } from "./music-catalog.js";
import { normalizePlan, planIssues } from "./plan.js";

/** Marks a version made by changing one part of the previous plan, with no model in between. */
export const DIRECT_EDIT = "Edición directa";

export const PlanEdit = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), scene: z.string().max(40), layer: z.string().max(40), text: z.string().trim().min(1).max(160) }),
  z.object({ type: z.literal("narration"), scene: z.string().max(40), text: z.string().trim().max(500) }),
  z.object({ type: z.literal("voice"), scene: z.string().max(40).optional().describe("Sin escena se graba de nuevo toda la voz"), profile: VoiceProfile.optional(), voiceId: z.string().regex(/^[A-Za-z0-9]{10,40}$/).optional() }),
  z.object({ type: z.literal("music"), kind: MusicKind.optional(), query: z.string().trim().min(3).max(100).optional(), level: z.number().min(0).max(1).optional(), free: z.boolean().optional() }),
  z.object({ type: z.literal("captions"), enabled: z.boolean().optional(), style: CaptionStyle.optional(), position: z.enum(["bottom", "center", "top"]).optional() }),
  z.object({ type: z.literal("remove"), scene: z.string().max(40) }),
]);
export type PlanEdit = z.infer<typeof PlanEdit>;

/** What an edit cannot do, said to the person. */
export class EditError extends Error {}

export interface EditedPlan {
  plan: StudioPlan;
  /** Ids of the scenes whose own content changed. */
  touched: string[];
  /** Another voice for the whole video, when one was chosen. */
  voiceId?: string;
  summary: string[];
  warnings: string[];
}

function sceneOf(plan: StudioPlan, id: string) {
  const scene = plan.scenes.find((item) => item.id === id);
  if (!scene) throw new EditError(`No hay una escena «${id}» en este video.`);
  return scene;
}

const inText = (text: string): SceneWord[] => text.split(/\s+/).filter(Boolean).map((word, i) => ({ text: word, fromMs: i * 1000, toMs: i * 1000 + 900 }));

/** Ties what waited for a word that is no longer said to the one that took its place in the phrase. */
function followWords(board: BoardLayer, before: string, after: string): BoardLayer {
  const [old, next] = [inText(before), inText(after)];
  if (next.length === 0) return board;
  const moved = new Map(lostMoments(board, next).flatMap((moment) => {
    const at = momentMs(moment.replace(/[+-]\d+$/, ""), old);
    if (at === undefined) return [];
    const index = Math.round((Math.round(at / 1000) / Math.max(1, old.length - 1)) * (next.length - 1));
    const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const word = plain(next[index]!.text);
    const turn = next.slice(0, index + 1).filter((item) => plain(item.text) === word).length;
    return [[moment, `${word}${turn > 1 ? `#${turn}` : ""}`] as const];
  }));
  return JSON.parse(JSON.stringify(board), (key, value: unknown) => (["in", "on", "out", "at", "strike"].includes(key) && typeof value === "string" ? (moved.get(value) ?? value) : value)) as BoardLayer;
}

/** Applies the edits to the plan of a finished video, one part at a time, and checks the result renders. */
export function applyEdits(previous: StudioPlan, edits: readonly PlanEdit[], has?: (id: string) => boolean): EditedPlan {
  let plan = structuredClone(previous);
  const touched = new Set<string>();
  const summary: string[] = [];
  let voiceId: string | undefined;
  for (const edit of edits) {
    if (edit.type === "text") {
      const shown = sceneOf(plan, edit.scene).layers.flatMap(layerTexts).find((item) => item.layer === edit.layer);
      if (!shown) throw new EditError(`La escena «${edit.scene}» no tiene un texto «${edit.layer}».`);
      if (shown.text !== edit.text) {
        summary.push(`texto de «${edit.scene}»: «${shown.text}» → «${edit.text}»`);
        shown.put(edit.text);
        touched.add(edit.scene);
      }
    } else if (edit.type === "narration") {
      const scene = sceneOf(plan, edit.scene);
      if (plan.audio.voice === "none") throw new EditError("Este video no tiene voz: no hay narración para cambiar.");
      if (!edit.text && scene.narration) {
        summary.push(`narración de «${edit.scene}» quitada`);
        delete scene.narration;
        touched.add(edit.scene);
      } else if (edit.text && scene.narration?.text !== edit.text) {
        summary.push(`narración de «${edit.scene}»: «${scene.narration?.text ?? ""}» → «${edit.text}»`);
        scene.layers = scene.layers.map((layer) => (isBoard(layer) ? followWords(layer, scene.narration?.text ?? "", edit.text) : layer));
        scene.narration = { delayMs: 150, ...scene.narration, text: edit.text };
        touched.add(edit.scene);
      }
    } else if (edit.type === "voice" && !edit.scene) {
      if (plan.audio.voice === "none" || !plan.scenes.some((scene) => scene.narration)) throw new EditError("Este video no tiene voz para regrabar.");
      if (edit.profile) plan.audio.profile = edit.profile;
      voiceId = edit.voiceId;
      for (const scene of plan.scenes) if (scene.narration) {
        scene.narration = { ...scene.narration, take: Math.min(50, (scene.narration.take ?? 0) + 1) };
        touched.add(scene.id);
      }
      summary.push("toda la voz regrabada");
    } else if (edit.type === "voice" && edit.scene) {
      const scene = sceneOf(plan, edit.scene);
      if (!scene.narration || plan.audio.voice === "none") throw new EditError(`La escena «${edit.scene}» no tiene voz para regrabar.`);
      scene.narration = { ...scene.narration, take: Math.min(50, (scene.narration.take ?? 0) + 1) };
      summary.push(`voz de «${edit.scene}» regrabada`);
      touched.add(edit.scene);
    } else if (edit.type === "music") {
      const { query: playing, ...rest } = plan.audio.music;
      const otherMood = edit.kind !== undefined && edit.kind !== rest.kind && edit.kind !== "none" && rest.kind !== "none";
      const music = { ...rest, ...(playing && !otherMood ? { query: playing } : {}), ...(edit.kind ? { kind: edit.kind } : {}), ...(edit.query ? { query: edit.query } : {}), ...(edit.level !== undefined ? { level: edit.level } : {}), ...(edit.free !== undefined ? { free: edit.free } : {}) };
      const song = edit.query ? songNamed(edit.query) : undefined;
      if (song) Object.assign(music, { kind: song.kind, bpm: song.bpm, query: song.title, free: true });
      if (JSON.stringify(music) !== JSON.stringify(plan.audio.music)) {
        summary.push(music.kind === "none" ? "música quitada" : `música: ${music.query ?? music.kind}${edit.level !== undefined ? `, volumen ${Math.round(music.level * 100)} %` : ""}`);
        plan.audio.music = music;
      }
    } else if (edit.type === "captions") {
      const captions = { ...plan.captions, ...(edit.enabled !== undefined ? { enabled: edit.enabled } : {}), ...(edit.style ? { style: edit.style } : {}), ...(edit.position ? { position: edit.position } : {}) };
      if (JSON.stringify(captions) !== JSON.stringify(plan.captions)) {
        summary.push(!captions.enabled ? "subtítulos apagados" : plan.captions.enabled && captions.style !== plan.captions.style ? `subtítulos: estilo ${CAPTION_STYLES[captions.style].name}` : "subtítulos prendidos");
        plan.captions = captions;
        for (const scene of plan.scenes) if (scene.narration) touched.add(scene.id);
      }
    } else if (edit.type === "remove") {
      sceneOf(plan, edit.scene);
      if (plan.scenes.length === 1) throw new EditError("No se puede sacar la única escena del video.");
      plan.scenes = plan.scenes.filter((scene) => scene.id !== edit.scene);
      touched.delete(edit.scene);
      summary.push(`escena «${edit.scene}» sacada`);
    }
  }
  if (summary.length === 0) throw new EditError("Esos cambios dejan el video igual que antes.");
  plan = normalizePlan(plan);
  const issues = planIssues(plan, has ? { has } : undefined);
  if (issues.errors.length > 0) throw new EditError(`El cambio no se puede dibujar: ${issues.errors.slice(0, 3).join(" ")}`);
  return { plan, touched: [...touched], ...(voiceId ? { voiceId } : {}), summary, warnings: issues.warnings.filter((warning) => /entra|borde|contraste|tapa/.test(warning)).slice(0, 4) };
}

/** The scenes that stay exactly as they were: all but the ones the edits touched. */
export function untouchedScenes(plan: StudioPlan, edited: EditedPlan): string[] {
  return plan.scenes.map((scene) => scene.id).filter((id) => !edited.touched.includes(id) && edited.plan.scenes.some((scene) => scene.id === id));
}
