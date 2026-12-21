import type { Scene, StudioStyle } from "@jarvis/contracts";

export type SceneWord = { text: string; fromMs: number; toMs: number };

export type SceneAsset = { file: string; kind: "image" | "video" };

/** Everything one scene needs to draw its frames; the same props always give the same pixels. */
export type StudioSceneProps = {
  scene: Scene;
  style: StudioStyle;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** Words of this scene's narration, in milliseconds from the start of the scene. */
  words: SceneWord[];
  captions: { enabled: boolean; style: "bold" | "clean" | "karaoke"; position: "bottom" | "center" | "top" };
  assetBase: string;
  assets: Record<string, SceneAsset>;
};
