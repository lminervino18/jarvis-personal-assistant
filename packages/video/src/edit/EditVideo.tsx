import montserrat700 from "@fontsource/montserrat/files/montserrat-latin-700-normal.woff2";
import montserrat800 from "@fontsource/montserrat/files/montserrat-latin-800-normal.woff2";
import montserrat900 from "@fontsource/montserrat/files/montserrat-latin-900-normal.woff2";
import { loadFont } from "@remotion/fonts";
import { useEffect, useState } from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, Freeze, Img, interpolate, OffthreadVideo, Sequence, useCurrentFrame } from "remotion";
import { loadFonts } from "../composition/fonts.js";
import { Captions, Graphics } from "./EditText.js";
import { asset, keyframeValue, placePicture, type EditClip, type EditTimeline } from "./timeline.js";

let fonts: Promise<unknown> | undefined;

function useFonts(): void {
  const [handle] = useState(() => delayRender("edit fonts"));
  useEffect(() => {
    fonts ??= Promise.all([
      loadFonts(),
      loadFont({ family: "Montserrat", url: montserrat700, weight: "700" }),
      loadFont({ family: "Montserrat", url: montserrat800, weight: "800" }),
      loadFont({ family: "Montserrat", url: montserrat900, weight: "900" }),
    ]);
    fonts.then(() => continueRender(handle)).catch((error: unknown) => cancelRender(error));
  }, [handle]);
}

/** The source picture of a clip at one of its frames: zoom and focus applied, covering the frame. */
function Picture({ timeline, clip, at, opacity = 1 }: { timeline: EditTimeline; clip: EditClip; at: number; opacity?: number }) {
  const zoom = keyframeValue(clip.zoom, at, (key) => key.value, { ease: true, isStep: (key) => Boolean(key.step) }) || 1;
  const moving = Math.min(at, clip.frames);
  const focus = { x: keyframeValue(clip.focus, moving, (key) => key.x) || 0.5, y: keyframeValue(clip.focus, moving, (key) => key.y) || 0.5 };
  const place = placePicture(timeline, { width: clip.sourceWidth, height: clip.sourceHeight }, focus, zoom);
  const style = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    width: place.width,
    height: place.height,
    transform: `translate(${place.left}px, ${place.top}px)`,
    filter: clip.blackAndWhite ? "grayscale(1) contrast(1.08)" : undefined,
    opacity,
  };
  const src = asset(timeline, clip.file);
  return clip.still ? <Img src={src} style={style} /> : <OffthreadVideo src={src} muted style={style} />;
}

function ClipView({ timeline, clip }: { timeline: EditTimeline; clip: EditClip }) {
  const frame = useCurrentFrame();
  const fade = clip.transition === "cut" ? 1 : interpolate(frame, [0, Math.max(1, clip.transitionFrames)], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  if (clip.still || frame < clip.frames) return <Picture timeline={timeline} clip={clip} at={frame} opacity={fade} />;
  return (
    <Freeze frame={clip.frames - 1}>
      <Picture timeline={timeline} clip={clip} at={frame} opacity={fade} />
    </Freeze>
  );
}

/** The previous clip held on its last frame while the next one dissolves in over it. */
function DissolveUnder({ timeline, clip }: { timeline: EditTimeline; clip: EditClip }) {
  const end = clip.frames + clip.freezeFrames - 1;
  return (
    <Freeze frame={Math.min(end, clip.frames - 1)}>
      <Picture timeline={timeline} clip={clip} at={end} />
    </Freeze>
  );
}

function EndCard({ timeline, text }: { timeline: EditTimeline; text: string }) {
  const frame = useCurrentFrame();
  const background = timeline.brand.colors[0] ?? "#0b0b0f";
  const fade = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: "clamp" });
  const rise = interpolate(frame, [0, 12], [24, 0], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ background, opacity: fade, alignItems: "center", justifyContent: "center", padding: 96 }}>
      {timeline.brand.logo && <Img src={asset(timeline, timeline.brand.logo)} style={{ maxWidth: "42%", maxHeight: "18%", objectFit: "contain", marginBottom: 56 }} />}
      <p style={{ margin: 0, color: "#fff", fontFamily: "Montserrat, Inter, sans-serif", fontWeight: 800, fontSize: timeline.width > timeline.height ? 72 : 84, lineHeight: 1.1, textAlign: "center", transform: `translateY(${rise}px)` }}>{text}</p>
    </AbsoluteFill>
  );
}

/** An edited video: clips framed and zoomed by keyframes, subtitles, graphics and a closing card. */
export const EditVideo: React.FC<EditTimeline> = (timeline) => {
  useFonts();
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      {timeline.clips.map((clip, index) => {
        const previous = timeline.clips[index - 1];
        return (
          <Sequence key={`${clip.file}-${clip.from}`} from={clip.from} durationInFrames={clip.frames + clip.freezeFrames} layout="none">
            {clip.transition === "dissolve" && previous && (
              <Sequence durationInFrames={clip.transitionFrames} layout="none">
                <DissolveUnder timeline={timeline} clip={previous} />
              </Sequence>
            )}
            <ClipView timeline={timeline} clip={clip} />
          </Sequence>
        );
      })}
      <Graphics timeline={timeline} />
      <Captions timeline={timeline} />
      {timeline.endCard && (
        <Sequence from={timeline.endCard.from} layout="none">
          <EndCard timeline={timeline} text={timeline.endCard.text} />
        </Sequence>
      )}
    </AbsoluteFill>
  );
};
