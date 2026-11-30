import { Composition } from "remotion";
import { JarvisVideo } from "../composition/JarvisVideo.js";
import { EditVideo } from "../edit/EditVideo.js";
import type { EditTimeline } from "../edit/timeline.js";
import { sampleTimeline } from "../sample.js";
import type { VideoTimeline } from "../timeline.js";

export const COMPOSITION_ID = "jarvis-video";
export const EDIT_COMPOSITION_ID = "jarvis-edit";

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

export const Root: React.FC = () => (
  <>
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
