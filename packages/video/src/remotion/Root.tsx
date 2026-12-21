import { Composition } from "remotion";
import { JarvisVideo } from "../composition/JarvisVideo.js";
import { EditVideo } from "../edit/EditVideo.js";
import type { EditTimeline } from "../edit/timeline.js";
import { sampleTimeline } from "../sample.js";
import { StudioScene } from "../studio/StudioScene.js";
import type { StudioSceneProps } from "../studio/types.js";
import type { VideoTimeline } from "../timeline.js";

export const COMPOSITION_ID = "jarvis-video";
export const EDIT_COMPOSITION_ID = "jarvis-edit";
export const STUDIO_COMPOSITION_ID = "studio-scene";

const emptyEdit: EditTimeline = {
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 60,
  clips: [],
  captions: [{ from: 0, to: 60, words: [{ text: "Vista", from: 0, to: 30, emphasis: "none" }, { text: "previa", from: 30, to: 60, emphasis: "highlight" }], y: 0.7 }],
  captionStyle: "bold",
  graphics: [],
  brand: { colors: [] },
  safe: { top: 220, right: 100, bottom: 360, left: 60 },
};

const emptyStudio: StudioSceneProps = {
  scene: { id: "vacio", name: "Vacía", durationMs: 1000, background: { kind: "solid", colors: ["bg"], angle: 180, stars: 0, grain: 0 }, layers: [], cues: [] },
  style: { palette: { bg: "#0b0b10", ink: "#ffffff", accent: "#7c5cff", accent2: "#22d3ee", paper: "#f4f1ea" }, fonts: { display: "Space Grotesk", body: "Inter" }, provisional: true },
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 30,
  words: [],
  captions: { enabled: false, style: "bold", position: "bottom" },
  assetBase: "",
  assets: {},
};

export const Root: React.FC = () => (
  <>
    <Composition
      id={STUDIO_COMPOSITION_ID}
      component={StudioScene}
      defaultProps={emptyStudio}
      fps={30}
      width={1080}
      height={1920}
      durationInFrames={30}
      calculateMetadata={({ props }: { props: StudioSceneProps }) => ({ durationInFrames: props.durationInFrames, fps: props.fps, width: props.width, height: props.height })}
    />
    <Composition
      id={COMPOSITION_ID}
      component={JarvisVideo}
      defaultProps={sampleTimeline()}
      fps={30}
      width={1080}
      height={1920}
      durationInFrames={30}
      calculateMetadata={({ props }: { props: VideoTimeline }) => ({
        durationInFrames: Math.max(1, Math.round((props.durationMs / 1000) * props.fps)),
        fps: props.fps,
        width: props.width,
        height: props.height,
      })}
    />
    <Composition
      id={EDIT_COMPOSITION_ID}
      component={EditVideo}
      defaultProps={emptyEdit}
      fps={30}
      width={1080}
      height={1920}
      durationInFrames={60}
      calculateMetadata={({ props }: { props: EditTimeline }) => ({ durationInFrames: props.durationInFrames, fps: props.fps, width: props.width, height: props.height })}
    />
  </>
);
