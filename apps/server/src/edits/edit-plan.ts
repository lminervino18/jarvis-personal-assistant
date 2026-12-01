import { z } from "zod";
import { SFX_KINDS } from "./audio.js";

export const FORMATS = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
} as const;

/**
 * A point of the edit, never a fixed second of the result:
 * «palabra@140.2» is that word said near second 140.2 of its source («:end» for its end);
 * «clip:intro», «clip:intro:end»; «beat:4» counts beats from the drop of the music (negative before it);
 * «start», «end». Any of them takes an offset: «datos@140:end+0.2». A bare number is a second of the result.
 */
const MAX_NOTES = 8;
const Anchor = z.union([z.string().trim().min(1).max(80), z.number().min(0)]);
export type Anchor = z.infer<typeof Anchor>;

const Clip = z.object({
  id: z.string().trim().min(1).max(30),
  source: z.string().trim().min(1).max(40),
  in: z.number().min(0),
  out: z.number().positive(),
  speed: z.number().min(0.25).max(4).default(1),
  framing: z
    .object({
      /** «fit» shows the whole picture over a blurred copy of itself; «action» follows the movement, for sports. */
      mode: z.enum(["face", "center", "fixed", "fit", "action"]).default("face"),
      zoom: z.number().min(1).max(3).default(1),
      push: z.number().min(1).max(3).optional(),
      x: z.number().min(0).max(1).optional(),
      y: z.number().min(0).max(1).optional(),
    })
    .default({ mode: "face", zoom: 1 }),
  punchIns: z.array(z.object({ at: Anchor, until: Anchor.optional(), zoom: z.number().min(1).max(3) })).max(8).default([]),
  freeze: z.object({ seconds: z.number().positive().max(8), audioTail: z.boolean().default(true) }).optional(),
  transition: z.enum(["cut", "fade", "dissolve"]).default("cut"),
  look: z.enum(["natural", "warm", "cool", "punchy", "bw"]).default("natural"),
  mute: z.boolean().default(false),
  voiceGainDb: z.number().min(-20).max(20).default(0),
});
export type PlanClip = z.infer<typeof Clip>;

const Graphic = z.object({
  family: z.enum(["viral", "premium", "organico"]).default("viral"),
  kind: z.enum(["titulo", "dato", "texto", "lower-third", "lista", "cta", "emoji", "logo"]),
  at: Anchor,
  until: Anchor.optional(),
  seconds: z.number().positive().max(30).optional(),
  text: z.string().max(140).optional(),
  detail: z.string().max(140).optional(),
  items: z.array(z.string().max(80)).max(6).optional(),
  position: z.enum(["auto", "top", "middle", "bottom"]).default("auto"),
});
export type PlanGraphic = z.infer<typeof Graphic>;

/** One cut of a video, written by the planner: everything that makes it, as data. */
export const EditPlan = z.object({
  title: z.string().trim().min(1).max(80),
  format: z.enum(["9:16", "4:5", "1:1", "16:9"]).default("9:16"),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
  clips: z.array(Clip).min(1).max(300),
  subtitles: z
    .object({
      enabled: z.boolean().default(false),
      /** As said, with marks: «|» separates blocks, *palabra* highlights, ^palabra^ enlarges, {🔥} adds what is not said. */
      text: z.string().max(20_000).optional(),
      style: z.enum(["bold", "clean", "karaoke", "cine"]).default("bold"),
      maxWords: z.number().int().min(1).max(8).default(3),
    })
    .default({ enabled: false, style: "bold", maxWords: 3 }),
  graphics: z.array(Graphic).max(120).default([]),
  music: z
    .array(
      z.object({
        source: z.string().trim().min(1).max(40),
        from: Anchor.default("start"),
        to: Anchor.default("end"),
        trackStart: z.number().min(0).default(0),
        levelDb: z.number().min(-40).max(6).default(-3),
        underVoiceDb: z.number().min(-40).max(0).default(-10),
        /** Seconds it takes to rise from silence, for music that comes in softly and grows. */
        fadeIn: z.number().min(0).max(60).default(0.25),
        fadeOut: z.number().min(0).max(20).optional(),
      }),
    )
    .max(6)
    .default([]),
  sfx: z.array(z.object({ kind: z.enum(SFX_KINDS), at: Anchor, gainDb: z.number().min(-30).max(6).default(-10) })).max(150).default([]),
  snapToBeat: z.boolean().default(false),
  brand: z
    .object({
      colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(4).default([]),
      logo: z.string().max(40).optional(),
    })
    .default({ colors: [] }),
  endCard: z.object({ text: z.string().trim().min(1).max(100), seconds: z.number().min(1).max(6).default(2.5) }).optional(),
  /** What the planner decided on its own and why, and what the owner should confirm, in short sentences. */
  notes: z
    .array(z.string())
    .default([])
    .transform((notes) => notes.slice(0, MAX_NOTES).map((note) => note.slice(0, 300))),
});
export type EditPlan = z.infer<typeof EditPlan>;
