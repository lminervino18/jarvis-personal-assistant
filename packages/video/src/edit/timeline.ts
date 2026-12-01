/** Where the picture of a clip looks, as fractions of the source picture, at a frame of the clip. */
export interface EditFocus {
  frame: number;
  x: number;
  y: number;
}

/** Zoom at a frame of the clip; `step` jumps to it (a punch-in) instead of easing from the previous one. */
export interface EditZoom {
  frame: number;
  value: number;
  step?: boolean;
}

export interface EditClip {
  /** The prepared picture, served next to the page: an MP4, or a JPEG for a photo. */
  file: string;
  still: boolean;
  /** Size of the source picture as shown, after rotation. */
  sourceWidth: number;
  sourceHeight: number;
  /** First frame of the video where the clip shows. */
  from: number;
  /** Frames of moving picture, then frames holding the last one. */
  frames: number;
  freezeFrames: number;
  focus: EditFocus[];
  zoom: EditZoom[];
  transition: "cut" | "fade" | "dissolve";
  transitionFrames: number;
  blackAndWhite: boolean;
}

export interface EditCaptionWord {
  text: string;
  from: number;
  to: number;
  emphasis: "none" | "highlight" | "big";
}

export interface EditCaption {
  from: number;
  to: number;
  words: EditCaptionWord[];
  /** Something added that is not said, like an emoji. */
  extra?: string;
  /** Vertical center of the block, as a fraction of the height, away from faces. */
  y: number;
}

export interface EditGraphic {
  kind: string;
  family: string;
  from: number;
  to: number;
  y: number;
  props: Record<string, unknown>;
}

/** Everything the composition draws for an edited video, in frames; sound is mixed apart. */
export type EditTimeline = {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** Base URL of the prepared files while rendering. */
  assetBase?: string;
  clips: EditClip[];
  captions: EditCaption[];
  captionStyle: "bold" | "clean" | "karaoke" | "cine";
  graphics: EditGraphic[];
  endCard?: { from: number; text: string };
  brand: { colors: string[]; font?: string; logo?: string };
  /** Margins the platform covers with its own buttons, in pixels. */
  safe: { top: number; right: number; bottom: number; left: number };
};

/** Size and position of a source picture covering the frame at a zoom, centered on the focus without uncovering edges. */
export function placePicture(frame: { width: number; height: number }, source: { width: number; height: number }, focus: { x: number; y: number }, zoom: number) {
  const cover = Math.max(frame.width / source.width, frame.height / source.height) * zoom;
  const width = source.width * cover;
  const height = source.height * cover;
  const clamp = (value: number, min: number) => Math.min(0, Math.max(min, value));
  return {
    width,
    height,
    left: clamp(frame.width / 2 - focus.x * width, frame.width - width),
    top: clamp(frame.height / 2 - focus.y * height, frame.height - height),
    /** How much the source is enlarged on screen; above 1 it is upscaled. */
    scale: cover,
  };
}

/** The value of keyframes at a frame: linear or eased between keyframes, or jumping at a step. */
export function keyframeValue<T extends { frame: number }>(keys: readonly T[], frame: number, read: (key: T) => number, options: { ease?: boolean; isStep?: (key: T) => boolean } = {}): number {
  const first = keys[0];
  if (!first) return 0;
  let previous = first;
  for (const key of keys) {
    if (key.frame > frame) {
      if (options.isStep?.(key) || key.frame === previous.frame) return read(previous);
      const progress = (frame - previous.frame) / (key.frame - previous.frame);
      const eased = !options.ease ? progress : progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
      return read(previous) + (read(key) - read(previous)) * eased;
    }
    previous = key;
  }
  return read(previous);
}

/** URL of a prepared file while rendering, or the bare name in the studio. */
export const asset = (timeline: EditTimeline, file: string) => (timeline.assetBase ? `${timeline.assetBase.replace(/\/+$/, "")}/${file}` : file);
