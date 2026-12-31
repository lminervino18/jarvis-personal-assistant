import { MusicKind, CaptionStyle, type StudioPlan } from "@jarvis/contracts";
import { z } from "zod";
import { normalizePlan, planIssues } from "./plan.js";

/** Marks a version made by changing one part of the previous plan, with no model in between. */
export const DIRECT_EDIT = "Edición directa";

export const PlanEdit = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), scene: z.string().max(40), layer: z.string().max(40), text: z.string().trim().min(1).max(160) }),
  z.object({ type: z.literal("narration"), scene: z.string().max(40), text: z.string().trim().max(500) }),
  z.object({ type: z.literal("voice"), scene: z.string().max(40) }),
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
  /** Whether the music changes: the cuts then follow the new beat and every scene is drawn again. */
  musicChanged: boolean;
  summary: string[];
  warnings: string[];
}

function sceneOf(plan: StudioPlan, id: string) {
  const scene = plan.scenes.find((item) => item.id === id);
  if (!scene) throw new EditError(`No hay una escena «${id}» en este video.`);
  return scene;
}

/** Applies the edits to the plan of a finished video, one part at a time, and checks the result renders. */
export function applyEdits(previous: StudioPlan, edits: readonly PlanEdit[], has?: (id: string) => boolean): EditedPlan {
  let plan = structuredClone(previous);
  const touched = new Set<string>();
  const summary: string[] = [];
  let musicChanged = false;
  for (const edit of edits) {
    if (edit.type === "text") {
      const layer = sceneOf(plan, edit.scene).layers.find((item) => item.id === edit.layer);
      if (!layer || layer.type !== "text") throw new EditError(`La escena «${edit.scene}» no tiene un texto «${edit.layer}».`);
      if (layer.text !== edit.text) {
        summary.push(`texto de «${edit.scene}»: «${layer.text}» → «${edit.text}»`);
        layer.text = edit.text;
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
        scene.narration = { delayMs: 150, ...scene.narration, text: edit.text };
        touched.add(edit.scene);
      }
    } else if (edit.type === "voice") {
      const scene = sceneOf(plan, edit.scene);
      if (!scene.narration || plan.audio.voice === "none") throw new EditError(`La escena «${edit.scene}» no tiene voz para regrabar.`);
      scene.narration = { ...scene.narration, take: Math.min(50, (scene.narration.take ?? 0) + 1) };
      summary.push(`voz de «${edit.scene}» regrabada`);
      touched.add(edit.scene);
    } else if (edit.type === "music") {
      const music = { ...plan.audio.music, ...(edit.kind ? { kind: edit.kind } : {}), ...(edit.query ? { query: edit.query } : {}), ...(edit.level !== undefined ? { level: edit.level } : {}), ...(edit.free !== undefined ? { free: edit.free } : {}) };
      if (JSON.stringify(music) !== JSON.stringify(plan.audio.music)) {
        musicChanged = musicChanged || music.kind !== plan.audio.music.kind || music.query !== plan.audio.music.query || music.free !== plan.audio.music.free;
        summary.push(music.kind === "none" ? "música quitada" : `música: ${music.query ?? music.kind}${edit.level !== undefined ? `, volumen ${Math.round(music.level * 100)} %` : ""}`);
        plan.audio.music = music;
      }
    } else if (edit.type === "captions") {
      const captions = { ...plan.captions, ...(edit.enabled !== undefined ? { enabled: edit.enabled } : {}), ...(edit.style ? { style: edit.style } : {}), ...(edit.position ? { position: edit.position } : {}) };
      if (JSON.stringify(captions) !== JSON.stringify(plan.captions)) {
        summary.push(captions.enabled ? "subtítulos prendidos" : "subtítulos apagados");
        plan.captions = captions;
        for (const scene of plan.scenes) if (scene.narration) touched.add(scene.id);
      }
    } else {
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
  return { plan, touched: [...touched], musicChanged, summary, warnings: issues.warnings.filter((warning) => /entra|borde|contraste|tapa/.test(warning)).slice(0, 4) };
}

/** The scenes that stay exactly as they were: all but the ones the edits touched, or none when the music moves the cuts. */
export function untouchedScenes(plan: StudioPlan, edited: EditedPlan): string[] {
  return edited.musicChanged ? [] : plan.scenes.map((scene) => scene.id).filter((id) => !edited.touched.includes(id) && edited.plan.scenes.some((scene) => scene.id === id));
}
