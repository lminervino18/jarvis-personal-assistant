import type { MusicShape, Span, TimedWord } from "./audio.js";

/** The main face at one moment, smoothed, as fractions of the picture as shown. */
export interface FacePoint {
  t: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Everything known about one file of the material: the base of every cut. */
export interface Asset {
  /** Short id the plan uses: «v1», «a1», «f1». */
  id: string;
  kind: "video" | "audio" | "image";
  name: string;
  /** Working copy inside the edit folder; the original is never touched. */
  file: string;
  sha256: string;
  duration: number;
  /** Size as shown, after the rotation phones record. */
  width: number;
  height: number;
  rotation: number;
  fps?: number;
  variableFps?: boolean;
  codec?: string;
  hdr: boolean;
  hasAudio: boolean;
  bitrate?: number;
  /** Why it looks recompressed, like a video sent by WhatsApp as a video. */
  lowQuality?: string;
  words: TimedWord[];
  speech: Span[];
  noiseFloorDb?: number;
  faces: FacePoint[];
  /** Where the movement is, for clips that follow the action; same shape as faces. */
  motion?: FacePoint[];
  /** The loudest moments, in seconds: shouts, hits, celebrations. */
  peaks?: number[];
  music?: MusicShape & { vocals: Span[] };
  /** Notes for the planner: off-camera voice, wind, invented transcription. */
  flags: string[];
}

export interface Material {
  assets: Asset[];
}
